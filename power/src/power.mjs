
// 电源管理：休眠阻止、唤醒恢复、电池策略、防抖
export function shouldBlockSleep(reason) {
  const blocking = ['download', 'sync', 'presentation', 'upload'];
  return blocking.includes(reason);
}

// 旧版按次数补偿、固定上限：唤醒瞬间会补跑多次，且 maxMissed 与任务语义无关。
// 保留以兼容旧调用；新代码改用 planWakeRecovery（按任务幂等性折叠、按任务容忍度判过期）。
export function catchUpAfterWake({ lastRunAt, intervalMs, now, maxMissed = 1 }) {
  if (!(intervalMs > 0) || now <= lastRunAt) return { runs: 0 };
  const missed = Math.floor((now - lastRunAt) / intervalMs);
  return { runs: Math.min(missed, maxMissed), missed, capped: missed > maxMissed };
}

// 只数休眠期间积压的到期触发点，结果仅用于记录，绝不作为入队次数。
// 反例：1s 周期休眠一周 = 604800 个点，按这个数入队会直接撑爆队列。
export function countDueTriggers({ lastRunAt, intervalMs, now } = {}) {
  if (!(intervalMs > 0) || now <= lastRunAt) return 0;
  return Math.floor((now - lastRunAt) / intervalMs);
}

// 时钟回拨检测：墙上时间方案必须处理 NTP 校时 / 手动改时间导致的 now 变小
export function detectClockRollback({ previousAt, now } = {}) {
  const deltaMs = now - previousAt;
  return { rolledBack: deltaMs < 0, deltaMs };
}

// 唤醒恢复规划（纯函数，now 由调用方注入，同一段休眠唤醒重放结果确定）。
// 结论一（合并规则）：休眠期间的到期点全部折叠成至多 1 次，折叠时刻取唤醒那一刻 now；
//   幂等任务合并执行，不幂等任务跳过并记录（records 恒为 O(1) 条，跳过数放在 meta 里）。
// 结论二（中断容忍阈值）：阈值取任务自带的 tolerableInterruptionMs（任务能容忍的最长中断），
//   中断超过它就放弃补偿、记告警并把下次调度对齐到下一周期，而不是用调度器里写死的固定值。
export function planWakeRecovery({
  lastRunAt,
  intervalMs,
  now,
  idempotent = true,
  tolerableInterruptionMs = Number.POSITIVE_INFINITY,
} = {}) {
  const neutral = (reasons, nextRunAt = null) => ({
    runs: 0, runAt: null, due: 0, folded: 0, skipped: 0,
    expired: false, nextRunAt, reasons, records: [],
  });
  if (!(intervalMs > 0)) return neutral(['invalid-interval']);
  if (now <= lastRunAt) return neutral(['not-due'], lastRunAt + intervalMs);

  const due = countDueTriggers({ lastRunAt, intervalMs, now });
  if (due === 0) return neutral(['not-due'], lastRunAt + intervalMs);

  const interruptionMs = now - lastRunAt;
  const expired = interruptionMs > tolerableInterruptionMs;
  const nextRunAt = lastRunAt + (due + 1) * intervalMs;
  const reasons = [];
  const records = [];
  let runs = 0;
  let skipped = 0;
  let folded = 0;

  if (expired) {
    reasons.push('expired');
    skipped = due;
    records.push({
      lv: 'warn',
      msg: 'wake-interruption-expired',
      meta: { due, interruptionMs, tolerableInterruptionMs },
    });
  } else if (idempotent) {
    // 折叠：due 个触发点 → 1 次，时刻取休眠结束的那一刻
    runs = 1;
    folded = due;
    reasons.push('folded');
    records.push({ lv: 'info', msg: 'wake-folded', meta: { folded: due, runAt: now } });
  } else {
    reasons.push('skipped-non-idempotent');
    skipped = due;
    records.push({ lv: 'warn', msg: 'wake-skipped-non-idempotent', meta: { skipped: due } });
  }

  return {
    runs,
    runAt: runs === 1 ? now : null,
    due,
    folded,
    skipped,
    expired,
    nextRunAt,
    reasons,
    records,
  };
}

// 结论三（超时基准）：超时只认墙上时间差值（Date.now 的 epoch ms），不数定时器 tick。
// 电池省电模式会把后台 1s 定时器合并拉长到几十秒，依赖 tick 计数会让本该超时的任务一直挂着；
// 墙上时间在定时器被限流期间照常前进，超时判断不受其精度影响。
export function checkTimeout({ startedAt, timeoutMs, now } = {}) {
  const elapsedWallMs = now - startedAt;
  const rolledBack = elapsedWallMs < 0;
  return {
    timedOut: !rolledBack && elapsedWallMs >= timeoutMs,
    elapsedWallMs,
    timeoutMs,
    marginMs: timeoutMs - elapsedWallMs,
    rolledBack,
  };
}

// 定时器漂移评估：观测间隔超出期望间隔 20%（验收要求的误差上限）即判定被系统合并/限流，
// 被标记的定时器只能当唤醒手段，不能再当超时或补偿的计时基准。
export function timerDrift({ expectedIntervalMs, observedIntervalMs, toleranceRatio = 0.2 } = {}) {
  const ratio = expectedIntervalMs > 0 ? observedIntervalMs / expectedIntervalMs : Number.NaN;
  return {
    ratio,
    toleranceRatio,
    coalesced: ratio > 1 + toleranceRatio,
    delayMs: observedIntervalMs - expectedIntervalMs,
  };
}

// 电池策略：低电量时降低刷新频率，但降到 0 会让界面僵死
export function refreshPolicy({ onBattery, percent }, { minHz = 1 } = {}) {
  if (!onBattery) return { hz: 60 };
  if (percent <= 20) return { hz: Math.max(minHz, 15), saver: true };
  return { hz: 30, saver: false };
}

// 防抖：系统会连续发多次电源事件，重复处理会闪屏
export function debounceEvents(events, { windowMs = 500 } = {}) {
  const out = [];
  let last = null;
  for (const e of events) {
    if (last !== null && e.at - last < windowMs && out.length && out[out.length - 1].type === e.type) continue;
    out.push(e);
    last = e.at;
  }
  return out;
}
