
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldBlockSleep, catchUpAfterWake, refreshPolicy, debounceEvents,
  countDueTriggers, detectClockRollback, planWakeRecovery, checkTimeout, timerDrift,
} from '../src/power.mjs';

test('下载时阻止休眠', () => {
  assert.equal(shouldBlockSleep('download'), true);
});
test('空闲不阻止', () => {
  assert.equal(shouldBlockSleep('idle'), false);
});

test('醒来补偿一次', () => {
  const r = catchUpAfterWake({ lastRunAt: 0, intervalMs: 1000, now: 5000 });
  assert.equal(r.runs, 1);
});
test('未到间隔不补', () => {
  assert.equal(catchUpAfterWake({ lastRunAt: 1000, intervalMs: 1000, now: 500 }).runs, 0);
});
test('超过上限被截断', () => {
  const r = catchUpAfterWake({ lastRunAt: 0, intervalMs: 100, now: 10000, maxMissed: 2 });
  assert.equal(r.runs, 2);
  assert.equal(r.capped, true);
});

test('插电全速', () => {
  assert.equal(refreshPolicy({ onBattery: false, percent: 100 }).hz, 60);
});
test('低电量降频但不为零', () => {
  const r = refreshPolicy({ onBattery: true, percent: 10 });
  assert.ok(r.hz >= 1);
  assert.equal(r.saver, true);
});
test('电池中等频率', () => {
  assert.equal(refreshPolicy({ onBattery: true, percent: 80 }).hz, 30);
});

test('连续同类事件被合并', () => {
  const r = debounceEvents([
    { type: 'sleep', at: 0 }, { type: 'sleep', at: 200 }, { type: 'sleep', at: 900 },
  ]);
  assert.equal(r.length, 2);
});
test('不同类型不合并', () => {
  const r = debounceEvents([{ type: 'sleep', at: 0 }, { type: 'wake', at: 100 }]);
  assert.equal(r.length, 2);
});
test('空事件返回空', () => {
  assert.deepEqual(debounceEvents([]), []);
});

// ---- 结论一：休眠期间触发点全部折叠成一次，折叠时刻取唤醒那一刻 ----
test('幂等任务：休眠期多个触发点折叠成一次，时刻为唤醒时刻', () => {
  const r = planWakeRecovery({
    lastRunAt: 0, intervalMs: 1000, now: 5000,
    idempotent: true, tolerableInterruptionMs: 60000,
  });
  assert.equal(r.due, 5);
  assert.equal(r.runs, 1);
  assert.equal(r.runAt, 5000);
  assert.equal(r.folded, 5);
  assert.equal(r.skipped, 0);
  assert.ok(r.reasons.includes('folded'));
  assert.equal(r.records.length, 1);
});

test('不幂等任务：触发点全部跳过，跳过数只记录不入队', () => {
  const r = planWakeRecovery({
    lastRunAt: 0, intervalMs: 1000, now: 5000,
    idempotent: false, tolerableInterruptionMs: 60000,
  });
  assert.equal(r.due, 5);
  assert.equal(r.runs, 0);
  assert.equal(r.skipped, 5);
  assert.ok(r.reasons.includes('skipped-non-idempotent'));
  // 记录恒为一条，避免长睡眠产生几十万条日志/队列项
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].meta.skipped, 5);
});

test('折叠规则与周期数无关：休眠一周也只跑一次，不撑爆队列', () => {
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const r = planWakeRecovery({
    lastRunAt: 0, intervalMs: 1000, now: weekMs,
    idempotent: true, tolerableInterruptionMs: weekMs + 1000,
  });
  assert.equal(r.due, 604800);
  assert.equal(r.runs, 1);
  assert.equal(r.records.length, 1);
  // 下次调度对齐下一周期，而不是从 now 重新起算造成相位漂移
  assert.equal(r.nextRunAt, 604801 * 1000);
});

// ---- 结论二：容忍阈值由任务能容忍的最长中断决定，而非调度器固定值 ----
test('中断超过任务容忍阈值：放弃补偿、告警、对齐下一周期', () => {
  const r = planWakeRecovery({
    lastRunAt: 0, intervalMs: 1000, now: 10000,
    idempotent: true, tolerableInterruptionMs: 5000,
  });
  assert.equal(r.expired, true);
  assert.equal(r.runs, 0);
  assert.equal(r.skipped, 10);
  assert.ok(r.reasons.includes('expired'));
  assert.equal(r.records[0].lv, 'warn');
  assert.equal(r.nextRunAt, 11000);
});

test('中断恰好在容忍阈值边界（不含）内：仍可折叠补偿', () => {
  const r = planWakeRecovery({
    lastRunAt: 0, intervalMs: 1000, now: 5000,
    idempotent: true, tolerableInterruptionMs: 5000,
  });
  assert.equal(r.expired, false);
  assert.equal(r.runs, 1);
});

test('不同任务给不同容忍阈值：同一中断时长结论不同', () => {
  const args = { lastRunAt: 0, intervalMs: 1000, now: 30000, idempotent: true };
  const tolerant = planWakeRecovery({ ...args, tolerableInterruptionMs: 60000 });
  const strict = planWakeRecovery({ ...args, tolerableInterruptionMs: 10000 });
  assert.equal(tolerant.runs, 1);
  assert.equal(strict.runs, 0);
  assert.equal(strict.expired, true);
});

test('未到到期点不触发，下次按原相位排期', () => {
  const r = planWakeRecovery({
    lastRunAt: 1000, intervalMs: 1000, now: 1500,
    idempotent: true, tolerableInterruptionMs: 60000,
  });
  assert.equal(r.runs, 0);
  assert.ok(r.reasons.includes('not-due'));
  assert.equal(r.nextRunAt, 2000);
});

test('非法间隔与时钟未前进均安全返回零次', () => {
  assert.equal(planWakeRecovery({ lastRunAt: 0, intervalMs: 0, now: 100 }).runs, 0);
  assert.equal(planWakeRecovery({ lastRunAt: 100, intervalMs: 10, now: 90 }).runs, 0);
});

// ---- 结论三：超时以墙上时间差值为准，不依赖定时器 tick 计数 ----
test('墙上时间超时：定时器被电池策略拉长也照常判定超时', () => {
  // 预期 1s 的 tick 实际 30s 才到（系统合并），但墙上时间已过 30s
  const r = checkTimeout({ startedAt: 0, timeoutMs: 1000, now: 30000 });
  assert.equal(r.timedOut, true);
  assert.equal(r.elapsedWallMs, 30000);
});

test('墙上时间未到不超时，余量按真实时间给', () => {
  const r = checkTimeout({ startedAt: 0, timeoutMs: 5000, now: 3000 });
  assert.equal(r.timedOut, false);
  assert.equal(r.marginMs, 2000);
});

test('时钟回拨不误判超时', () => {
  const r = detectClockRollback({ previousAt: 10000, now: 9000 });
  assert.equal(r.rolledBack, true);
  const t = checkTimeout({ startedAt: 0, timeoutMs: 1000, now: -500 });
  assert.equal(t.timedOut, false);
  assert.equal(t.rolledBack, true);
});

test('定时器漂移：观测间隔超出期望 20% 判定被合并', () => {
  assert.equal(timerDrift({ expectedIntervalMs: 1000, observedIntervalMs: 1200 }).coalesced, false);
  assert.equal(timerDrift({ expectedIntervalMs: 1000, observedIntervalMs: 1201 }).coalesced, true);
  // 电池模式把 1s 拉长到几十秒
  assert.equal(timerDrift({ expectedIntervalMs: 1000, observedIntervalMs: 30000 }).coalesced, true);
});

test('到期点计数只用于记录，绝不等于入队次数', () => {
  assert.equal(countDueTriggers({ lastRunAt: 0, intervalMs: 100, now: 10000 }), 100);
  const r = planWakeRecovery({
    lastRunAt: 0, intervalMs: 100, now: 10000,
    idempotent: true, tolerableInterruptionMs: 500,
  });
  assert.equal(r.due, 100);
  assert.equal(r.runs, 0);
  assert.equal(r.skipped, 100);
});

// ---- 确定性：同一段休眠唤醒过程重放两次，触发次数与完整规划完全一致 ----
test('同一段休眠唤醒重放两次给同样的触发次数', () => {
  const scenario = {
    lastRunAt: 1000, intervalMs: 2000, now: 1000 + 7 * 2000 + 300,
    idempotent: true, tolerableInterruptionMs: 120000,
  };
  const first = planWakeRecovery(scenario);
  const second = planWakeRecovery(scenario);
  assert.deepEqual(second, first);
  assert.equal(first.runs, second.runs);
});

test('20% 计时抖动不改变合并结论：幂等恒为 1 次、不幂等恒为 0 次', () => {
  const baseNow = 5000;
  const jitter = [0.8, 0.9, 1.0, 1.1, 1.2].map((k) => Math.round(baseNow * k));
  for (const now of jitter) {
    const r = planWakeRecovery({
      lastRunAt: 0, intervalMs: 1000, now,
      idempotent: true, tolerableInterruptionMs: 60000,
    });
    assert.equal(r.runs, 1, `幂等任务在 now=${now} 时应仍折叠为 1 次`);
  }
  for (const now of jitter) {
    const r = planWakeRecovery({
      lastRunAt: 0, intervalMs: 1000, now,
      idempotent: false, tolerableInterruptionMs: 60000,
    });
    assert.equal(r.runs, 0, `不幂等任务在 now=${now} 时应始终跳过`);
  }
});
