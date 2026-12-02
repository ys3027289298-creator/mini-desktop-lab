
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  taskbarProgress, recentItems, shouldRefreshThumb, badge,
  TASK_END_REASONS, residualRisk, createTaskProgress,
  STATE_BINDING_LEVEL, createAppProgressStore,
  createTaskbarBridge, isStuckAtFull,
  HINT_OPTIONS, rankHints, chooseHint, pickHint,
} from '../src/dock.mjs';

test('正常进度', () => {
  const p = taskbarProgress(5, 10);
  assert.equal(p.value, 0.5);
});
test('不确定态', () => {
  assert.equal(taskbarProgress(0, 0, 'indeterminate').state, 'indeterminate');
});
test('错误态', () => {
  assert.equal(taskbarProgress(5, 10, 'error').state, 'error');
});
test('零总数不显示', () => {
  assert.equal(taskbarProgress(0, 0).state, 'none');
});
test('进度不超过 1', () => {
  assert.equal(taskbarProgress(20, 10).value, 1);
});

test('零清除徽标', () => {
  assert.equal(badge(0).clear, true);
});
test('正数显示', () => {
  assert.equal(badge(3).text, '3');
});
test('超 99 显示加号', () => {
  assert.equal(badge(120).text, '99+');
});
test('负数也清除', () => {
  assert.equal(badge(-1).clear, true);
});

test('最近项去重', () => {
  const r = recentItems([{ path: 'a' }, { path: 'a' }, { path: 'b' }]);
  assert.equal(r.length, 2);
});
test('超过上限截断', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ path: 'p' + i }));
  assert.equal(recentItems(items, { max: 5 }).length, 5);
});

test('可见时不刷新缩略图', () => {
  assert.equal(shouldRefreshThumb(true, 0, 10000), false);
});
test('最小化且陈旧要刷新', () => {
  assert.equal(shouldRefreshThumb(false, 0, 10000), true);
});
test('刚画过不刷新', () => {
  assert.equal(shouldRefreshThumb(false, 9500, 10000), false);
});

// —— 根因一：结束回调只挂在完成事件上，取消路径没清进度条 ——

test('残留概率=未清理路径数/总路径数', () => {
  // 旧实现：成功、失败清了，取消没清 → 1/3
  const old = [
    { reason: 'success', cleared: true },
    { reason: 'error', cleared: true },
    { reason: 'cancelled', cleared: false },
  ];
  assert.equal(residualRisk(old), 1 / 3);
  // 统一出口后三条路径全清 → 0
  const fixed = old.map((p) => ({ ...p, cleared: true }));
  assert.equal(residualRisk(fixed), 0);
});
test('没有路径时残留概率为 0', () => {
  assert.equal(residualRisk([]), 0);
});
test('统一出口：成功/失败/取消都清进度', () => {
  for (const reason of TASK_END_REASONS) {
    const tp = createTaskProgress();
    tp.start('t');
    tp.update('t', 10, 10); // 已到 100%
    const r = tp.finish('t', reason);
    assert.equal(r.ok, true);
    assert.deepEqual(r.display, { state: 'none', value: 0 });
    assert.equal(tp.current(), null);
  }
});
test('统一出口后残留概率降为零（修复前后对比）', () => {
  const tp = createTaskProgress();
  const paths = TASK_END_REASONS.map((reason) => {
    tp.start('t-' + reason);
    const r = tp.finish('t-' + reason, reason);
    return { reason, cleared: r.display.state === 'none' };
  });
  assert.equal(residualRisk(paths), 0);
});
test('未启动的任务不能重复结束', () => {
  assert.equal(createTaskProgress().finish('x').reason, 'no_such_task');
});

// —— 根因二：进度绑在窗口上，最小化到托盘窗口销毁、重建后句柄变了状态丢失 ——

test('状态绑定在应用层而不是窗口', () => {
  assert.equal(STATE_BINDING_LEVEL, 'app');
});
test('窗口销毁期间的状态更新不丢，重建后重放', () => {
  const received = [];
  const store = createAppProgressStore({ apply: (h, s) => received.push({ h, s }) });
  store.bindWindow('hwnd-1');
  store.set({ state: 'normal', value: 0.4 });
  // 最小化到托盘，窗口销毁：句柄置空（这里模拟直接重绑），期间仍可写状态
  store.bindWindow(null);
  store.set({ state: 'normal', value: 0.8 });
  assert.equal(received.length, 1); // 无窗口可下发，但状态已存在应用层
  // 恢复时窗口重建，句柄变化
  const replayed = store.rebindWindow('hwnd-2');
  assert.deepEqual(replayed, { state: 'normal', value: 0.8 });
  assert.equal(received.at(-1).h, 'hwnd-2');
  assert.deepEqual(received.at(-1).s, { state: 'normal', value: 0.8 });
});
test('同一串任务状态重放两次得到完全相同的显示', () => {
  const seq = [
    { state: 'normal', value: 0.2 },
    { state: 'normal', value: 0.6 },
    { state: 'paused', value: 0 },
    { state: 'normal', value: 1 },
    { state: 'none', value: 0 },
  ];
  function run() {
    const store = createAppProgressStore();
    const out = [];
    for (const s of seq) {
      store.set(s);
      out.push(store.replay());
    }
    return out;
  }
  assert.deepEqual(run(), run());
});
test('重放是纯函数式读取，不改变历史', () => {
  const store = createAppProgressStore();
  store.set({ state: 'normal', value: 0.5 });
  const before = store.history().length;
  store.replay();
  store.replay();
  assert.equal(store.history().length, before);
});
test('clear 写入 none 状态并能在重建后重放', () => {
  const store = createAppProgressStore();
  store.bindWindow('a');
  store.set({ state: 'normal', value: 1 });
  store.clear();
  assert.deepEqual(store.rebindWindow('b'), { state: 'none', value: 0 });
});

// —— 根因三：部分安装方式没注册任务栏接口，调用静默失败；按返回状态判断而非异常 ——

test('接口可用时正常显示', () => {
  const bridge = createTaskbarBridge({ setProgress: () => ({ ok: true }) });
  const r = bridge.setProgress({ state: 'normal', value: 0.5 });
  assert.equal(r.displayed, true);
  assert.equal(bridge.available, true);
});
test('静默失败（不抛异常）按返回状态识别并回退应用内提示', () => {
  const fallbacks = [];
  const bridge = createTaskbarBridge(
    { setProgress: () => ({ ok: false, reason: 'no_taskbar_registration' }) },
    { onFallback: (f) => fallbacks.push(f) },
  );
  const r = bridge.setProgress({ state: 'normal', value: 0.5 }, 'in-app-banner');
  assert.equal(r.displayed, false);
  assert.equal(r.fallback, true);
  assert.equal(r.hint, 'in-app-banner');
  assert.equal(bridge.available, false);
  assert.equal(fallbacks[0].reason, 'no_taskbar_registration');
});
test('抛异常只是兜底信号，同样判定为不可用', () => {
  const bridge = createTaskbarBridge({ setProgress: () => { throw new Error('boom'); } });
  const r = bridge.setProgress({ state: 'normal', value: 1 });
  assert.equal(r.displayed, false);
  assert.equal(bridge.available, false);
  assert.equal(r.reason, 'threw');
});
test('不可用后若接口恢复（返回 ok）可重新显示', () => {
  let ok = false;
  const bridge = createTaskbarBridge({ setProgress: () => (ok ? { ok: true } : { ok: false }) });
  assert.equal(bridge.setProgress({ state: 'normal', value: 0.1 }).displayed, false);
  ok = true;
  assert.equal(bridge.setProgress({ state: 'normal', value: 0.2 }).displayed, true);
});

// —— 反例：进度卡在 100% 不清掉，用户以为任务卡死 ——

test('满进度但任务仍在跑不算卡死', () => {
  assert.equal(isStuckAtFull({ state: 'normal', value: 1 }, { finishedAt: null, now: 100 }), false);
});
test('结束后满进度超过宽限期判定为残留', () => {
  const d = { state: 'normal', value: 1 };
  assert.equal(isStuckAtFull(d, { finishedAt: 100, now: 601, graceMs: 500 }), true);
});
test('正好到宽限期边界不算残留（与缩略图陈旧判定一致用严格大于）', () => {
  const d = { state: 'normal', value: 1 };
  assert.equal(isStuckAtFull(d, { finishedAt: 100, now: 600, graceMs: 500 }), false);
});
test('宽限期内不算残留', () => {
  const d = { state: 'normal', value: 1 };
  assert.equal(isStuckAtFull(d, { finishedAt: 100, now: 300, graceMs: 500 }), false);
});
test('已清成 none 不算残留', () => {
  assert.equal(isStuckAtFull({ state: 'none', value: 0 }, { finishedAt: 100, now: 999 }), false);
});

// —— 两种提示方式对照：任务栏进度条 vs 托盘角标，按可见性与兼容性排序 ——

test('两种方式各有一次可见性与兼容性评分', () => {
  assert.equal(HINT_OPTIONS.length, 2);
  for (const o of HINT_OPTIONS) {
    assert.ok(o.visibility >= 0 && o.visibility <= 1);
    assert.ok(o.compatibility >= 0 && o.compatibility <= 1);
  }
});
test('等权下任务栏进度条靠可见性胜出', () => {
  const ranked = rankHints();
  assert.equal(ranked[0].id, 'taskbar-progress');
  assert.ok(ranked[0].score > ranked[1].score);
});
test('强调兼容性时托盘角标胜出', () => {
  assert.equal(chooseHint(HINT_OPTIONS, { wVisibility: 0.2, wCompatibility: 0.8 }), 'tray-badge');
});
test('强调可见性时任务栏进度条胜出', () => {
  assert.equal(chooseHint(HINT_OPTIONS, { wVisibility: 0.8, wCompatibility: 0.2 }), 'taskbar-progress');
});
test('排序对相同输入稳定', () => {
  assert.deepEqual(rankHints().map((r) => r.id), rankHints().map((r) => r.id));
});
test('接口不可用直接选托盘角标，不看权重', () => {
  assert.equal(pickHint({ interfaceAvailable: false }, HINT_OPTIONS, { wVisibility: 0.9 }), 'tray-badge');
});
test('接口可用时按加权结果选择', () => {
  assert.equal(pickHint({ interfaceAvailable: true }), 'taskbar-progress');
});
