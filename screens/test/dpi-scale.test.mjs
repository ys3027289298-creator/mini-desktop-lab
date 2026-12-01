
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCALE_STEP,
  SCALE_DEBOUNCE_MS,
  toDIP,
  toPhysical,
  screenOf,
  unionRect,
  transferScale,
  screenKey,
  isPrimaryScreen,
  sortScreens,
  primaryScreen,
  scaleGapSteps,
  crossScreenPolicy,
  scaleForWindow,
  renderScale,
  watchScale,
  createScaleDebouncer,
  seamCount,
  layoutRow,
  maxAdjacentDrift,
  compareRounding,
  layoutWindows,
  rehomeWindows,
} from '../src/screens.mjs';

const LAPTOP = { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true };

function fakeEmitter() {
  const map = new Map();
  return {
    on(ev, fn) { (map.get(ev) ?? map.set(ev, new Set()).get(ev)).add(fn); },
    removeListener(ev, fn) { map.get(ev)?.delete(fn); },
    emit(ev, ...args) { for (const fn of map.get(ev) ?? []) fn(...args); },
    count(ev) { return (map.get(ev) ?? new Set()).size; },
    total() { let n = 0; for (const s of map.values()) n += s.size; return n; },
  };
}

// 可控计时器：不依赖真实时间，重放可确定
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const q = new Map();
  return {
    schedule(fn, ms) { const id = ++seq; q.set(id, { fn, at: now + ms }); return id; },
    cancel(id) { q.delete(id); },
    advance(ms) {
      now += ms;
      const due = [...q.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of due) { q.delete(id); t.fn(); }
    },
    get size() { return q.size; },
  };
}

// ---------------------------------------------------------------------------
// 原有换算

test('物理转 DIP', () => {
  assert.equal(toDIP(200, 2), 100);
});
test('DIP 转物理', () => {
  assert.equal(toPhysical(100, 2), 200);
});
test('缩放非法返回 -1', () => {
  assert.equal(toDIP(100, 0), -1);
});
test('窗口归属中心所在屏', () => {
  const screens = [{ x: 0, y: 0, w: 1920, h: 1080 }, { x: 1920, y: 0, w: 1920, h: 1080 }];
  assert.equal(screenOf({ x: 2000, y: 100, w: 400, h: 300 }, screens).x, 1920);
});
test('窗口中心在空隙返回 null', () => {
  const screens = [{ x: 0, y: 0, w: 100, h: 100 }, { x: 500, y: 0, w: 100, h: 100 }];
  assert.equal(screenOf({ x: 250, y: 0, w: 100, h: 100 }, screens), null);
});
test('无屏幕返回 null', () => {
  assert.equal(screenOf({ x: 0, y: 0, w: 1, h: 1 }, []), null);
});
test('并集覆盖所有屏', () => {
  const r = unionRect([{ x: 0, y: 0, w: 100, h: 100 }, { x: 200, y: 50, w: 100, h: 100 }]);
  assert.deepEqual(r, { x: 0, y: 0, w: 300, h: 150 });
});
test('跨屏缩放保持视觉尺寸', () => {
  const w = transferScale({ x: 0, y: 0, w: 400, h: 300 }, 1, 2);
  assert.equal(w.w, 800);
});
test('缩回小屏', () => {
  const w = transferScale({ x: 0, y: 0, w: 400, h: 300 }, 2, 1);
  assert.equal(w.w, 200);
});
test('非法缩放返回 null', () => {
  assert.equal(transferScale({ w: 1, h: 1 }, 0, 2), null);
});

// ---------------------------------------------------------------------------
// 结论一：缩放监听

test('缩放变化后渲染比例跟着变，不再用启动快照', () => {
  const screens = [{ ...LAPTOP }];
  const win = { x: 100, y: 100, w: 400, h: 300 };
  const before = renderScale(win, screens, 1);
  screens[0].scale = 1.5; // 系统缩放变了
  const after = renderScale(win, screens, before);
  assert.equal(before, 1);
  assert.equal(after, 1.5);
});

test('监听器订阅并收到变化，stop 后解除', () => {
  const em = fakeEmitter();
  const got = [];
  const w = watchScale(em, (p) => got.push(p), { delayMs: 0, schedule: (fn) => setTimeout(fn, 0), cancel: clearTimeout });
  em.emit('display-metrics-changed', { scale: 1.5 });
  assert.equal(em.total(), 4, '四个事件都订阅');
  w.stop();
  assert.equal(em.total(), 0, 'stop 后全部解除');
  assert.equal(got.length, 0, '停止前尚未落地');
});

test('半秒内两次变化合并成一次重排', () => {
  const timers = fakeTimers();
  const em = fakeEmitter();
  let applied = 0;
  const appliedValues = [];
  const w = watchScale(em, (p) => { applied++; appliedValues.push(p.scale); }, {
    delayMs: SCALE_DEBOUNCE_MS,
    schedule: timers.schedule.bind(timers),
    cancel: timers.cancel.bind(timers),
  });
  // 跨越两屏边界：中心先判进右屏，又判回左屏
  em.emit('display-metrics-changed', { scale: 1.25 });
  timers.advance(200);
  em.emit('display-metrics-changed', { scale: 1 });
  assert.equal(applied, 0, '防抖窗口内不重排');
  timers.advance(SCALE_DEBOUNCE_MS); // 距第二次满一个防抖窗口
  assert.equal(applied, 1);
  assert.deepEqual(appliedValues, [1], '只按最后一次变化重排');
  w.stop();
});

test('超过防抖窗口的两次变化各排一次', () => {
  const timers = fakeTimers();
  const em = fakeEmitter();
  const seen = [];
  const w = watchScale(em, (p) => seen.push(p.scale), {
    delayMs: SCALE_DEBOUNCE_MS,
    schedule: timers.schedule.bind(timers),
    cancel: timers.cancel.bind(timers),
  });
  em.emit('display-metrics-changed', { scale: 1.25 });
  timers.advance(SCALE_DEBOUNCE_MS);
  em.emit('display-metrics-changed', { scale: 1.5 });
  timers.advance(SCALE_DEBOUNCE_MS);
  assert.deepEqual(seen, [1.25, 1.5]);
  w.stop();
});

test('flush 立即派发待处理的切换', () => {
  const timers = fakeTimers();
  const em = fakeEmitter();
  let seen = null;
  const w = watchScale(em, (p) => { seen = p.scale; }, {
    delayMs: SCALE_DEBOUNCE_MS,
    schedule: timers.schedule.bind(timers),
    cancel: timers.cancel.bind(timers),
  });
  em.emit('display-metrics-changed', { scale: 2 });
  assert.equal(seen, null);
  w.flush();
  assert.equal(seen, 2);
  w.stop();
});

test('监听回调抛错不影响后续派发', () => {
  const timers = fakeTimers();
  const em = fakeEmitter();
  let calls = 0;
  const w = watchScale(em, () => { calls++; throw new Error('boom'); }, {
    delayMs: 0,
    schedule: timers.schedule.bind(timers),
    cancel: timers.cancel.bind(timers),
  });
  em.emit('display-metrics-changed', {});
  timers.advance(0);
  em.emit('display-metrics-changed', {});
  timers.advance(0);
  assert.equal(calls, 2);
  w.stop();
});

test('防抖器独立使用', () => {
  const timers = fakeTimers();
  const d = createScaleDebouncer({
    delayMs: SCALE_DEBOUNCE_MS,
    schedule: timers.schedule.bind(timers),
    cancel: timers.cancel.bind(timers),
  });
  const out = [];
  d.push(1.25, (s) => out.push(s));
  d.push(1.5, (s) => out.push(s));
  timers.advance(SCALE_DEBOUNCE_MS);
  assert.deepEqual(out, [1.5]);
});

// ---------------------------------------------------------------------------
// 结论二：跨屏策略

test('缩放差不到一档按主屏渲染', () => {
  // 100% 与 125%：差 1 档 → 边界处是「到一档」，按窗口中心
  // 这里用 100% 与 120%：差 0.2 < 0.25
  const screens = [{ ...LAPTOP }, { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.2 }];
  assert.ok(Math.abs(scaleGapSteps(1, 1.2) - 0.8) < 1e-9);
  assert.equal(crossScreenPolicy(screens), 'primary');
  const win = { x: 2000, y: 100, w: 400, h: 300 };
  assert.equal(scaleForWindow(win, screens), 1, '副屏上的窗仍按主屏 100% 渲染');
});

test('缩放差到一档按窗口中心所在屏切', () => {
  const screens = [{ ...LAPTOP }, { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.5 }];
  assert.equal(scaleGapSteps(1, 1.5), 2);
  assert.equal(crossScreenPolicy(screens), 'window-center');
  assert.equal(scaleForWindow({ x: 2000, y: 100, w: 400, h: 300 }, screens), 1.5);
  assert.equal(scaleForWindow({ x: 100, y: 100, w: 400, h: 300 }, screens), 1);
});

test('恰好差一档（0.25）按窗口中心', () => {
  const screens = [{ ...LAPTOP }, { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.25 }];
  assert.equal(scaleGapSteps(1, 1.25), 1);
  assert.equal(crossScreenPolicy(screens), 'window-center');
});

test('窗口中心在屏间空隙时按重叠最大的屏', () => {
  const screens = [
    { x: 0, y: 0, w: 1000, h: 800, scale: 1, primary: true },
    { x: 1200, y: 0, w: 1000, h: 800, scale: 2 },
  ];
  // 中心在 1000~1200 的空隙里，窗口偏左屏多一点
  const win = { x: 700, y: 100, w: 400, h: 300 }; // 中心 900 → 左屏
  assert.equal(scaleForWindow(win, screens), 1);
});

test('无法判定比例时保留上一次，不用 0 重排', () => {
  assert.equal(renderScale({ x: 0, y: 0, w: 10, h: 10 }, [], 1.5), 1.5);
  assert.equal(renderScale({ x: 0, y: 0, w: 10, h: 10 }, [], 0), 1);
});

test('同一配置窗口跨两屏只重排一次', () => {
  const timers = fakeTimers();
  const d = createScaleDebouncer({
    delayMs: SCALE_DEBOUNCE_MS,
    schedule: timers.schedule.bind(timers),
    cancel: timers.cancel.bind(timers),
  });
  const screens = [{ ...LAPTOP }, { x: 1920, y: 0, w: 2560, h: 1440, scale: 2 }];
  const centerStraddling = { x: 1700, y: 100, w: 600, h: 300 }; // 中心 2000 → 右屏
  const applies = [];
  d.push(scaleForWindow(centerStraddling, screens), (s) => applies.push(s));
  // 拖动 20px 后中心回到左屏，又拖回去
  d.push(scaleForWindow({ ...centerStraddling, x: 1680 }, screens), (s) => applies.push(s));
  d.push(scaleForWindow({ ...centerStraddling, x: 1700 }, screens), (s) => applies.push(s));
  timers.advance(SCALE_DEBOUNCE_MS);
  assert.deepEqual(applies, [2], '半秒内只重排一次');
});

// ---------------------------------------------------------------------------
// 结论三：尺寸取整

test('缝隙数只数带小数的物理边', () => {
  assert.equal(seamCount([100, 100], 1.25), 0, '125、250 都是整像素，没有缝隙');
  assert.equal(seamCount([100, 100], 1.5), 0, '150、300 都是整像素');
  assert.equal(seamCount([33, 100], 1.5), 2, '49.5 与 199.5 两条边带小数');
});
test('缝隙数：非整数缩放下多条边带小数', () => {
  assert.equal(seamCount([33.3], 1.25), 1);
  assert.equal(seamCount([100, 100, 100], 2), 0);
  assert.equal(seamCount([100, 100, 100], 0), -1);
});

test('三种取整各自的偏置', () => {
  const widths = [33, 33, 33];
  const floor = layoutRow(widths, 1.5, 'floor');
  const ceil = layoutRow(widths, 1.5, 'ceil');
  const accum = layoutRow(widths, 1.5, 'accum');
  // 33*1.5 = 49.5：向下 49、向上 50
  assert.deepEqual(floor.physical, [49, 49, 49]);
  assert.deepEqual(ceil.physical, [50, 50, 50]);
  assert.deepEqual(accum.physical, [50, 49, 50], '累计补偿把余数带到下一次');
  assert.ok(floor.finalDrift < 0, '向下整体偏小');
  assert.ok(ceil.finalDrift > 0, '向上整体偏大');
  assert.ok(Math.abs(accum.finalDrift) <= 1, '累计补偿最终误差有界');
});

test('按相邻交界最大错位排序，累计补偿最稳', () => {
  const widths = [13.5, 17.25, 44.75, 99.9, 7.125, 31.6, 55.4];
  const ordered = compareRounding(widths, 1.75);
  // 三种都偏离理想位置，排名只看相邻错位；累计补偿排第一
  assert.equal(ordered[0].mode, 'accum');
  assert.ok(ordered[0].maxDrift <= 0.5 + 1e-9, '累计补偿的单步误差不超过半像素');
  assert.ok(ordered[0].maxDrift <= ordered[1].maxDrift);
  assert.ok(ordered[0].maxDrift <= ordered[2].maxDrift);
});

test('同方向取整：相邻元素边对齐，不出现 floor/ceil 混用', () => {
  const widths = [33, 33, 33];
  const f = layoutRow(widths, 1.5, 'floor');
  const c = layoutRow(widths, 1.5, 'ceil');
  for (let i = 1; i < f.physical.length; i++) {
    assert.equal(f.physical[i], f.physical[0], '向下时每格等宽');
    assert.equal(c.physical[i], c.physical[0], '向上时每格等宽');
  }
});

test('同一布局重放两次结果逐位相同', () => {
  const widths = [13.5, 17.25, 44.75, 99.9, 7.125];
  const a = layoutRow(widths, 1.75, 'accum');
  const b = layoutRow(widths, 1.75, 'accum');
  assert.deepEqual(a, b);
  assert.deepEqual(a.physical, b.physical);
  assert.deepEqual(a.edges, b.edges);
});

test('非法输入返回 null / -1', () => {
  assert.equal(layoutRow([1], 0), null);
  assert.equal(layoutRow([1], 1, 'round'), null);
  assert.equal(maxAdjacentDrift([1], 0), -1);
});

// ---------------------------------------------------------------------------
// 屏幕排序：同一套配置重放要一致

test('屏幕枚举顺序不影响主屏选择', () => {
  const a = { x: 1920, y: 0, w: 1920, h: 1080, scale: 1.5, id: 'secondary' };
  const b = { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true, id: 'primary' };
  assert.equal(screenKey(primaryScreen([a, b]), [a, b]), 'id:primary');
  assert.equal(screenKey(primaryScreen([b, a]), [a, b]), 'id:primary');
  assert.deepEqual(sortScreens([a, b]).map(screenKey), sortScreens([b, a]).map(screenKey));
});

test('未显式标记时原点屏是主屏', () => {
  assert.equal(isPrimaryScreen({ x: 0, y: 0, w: 1920, h: 1080 }), true);
  assert.equal(isPrimaryScreen({ x: 1920, y: 0, w: 1920, h: 1080 }), false);
});

// ---------------------------------------------------------------------------
// 整套布局 / 拔屏反例

test('整套布局对同一配置重放一致', () => {
  const screens = [{ ...LAPTOP }, { x: 1920, y: 0, w: 1920, h: 1080, scale: 1.5, id: 'ext' }];
  const wins = [
    { id: 'main', x: 100, y: 100, w: 400, h: 300, widths: [33, 33, 33] },
    { id: 'tool', x: 2400, y: 200, w: 300, h: 200, widths: [50, 50] },
  ];
  const a = layoutWindows(wins, screens);
  const b = layoutWindows(wins, [...screens].reverse());
  assert.deepEqual(a, b, '屏幕枚举顺序不同，结果相同');
});

test('窗口拖到不同缩放的屏，比例跟着变但尺寸不再按旧源屏渲染', () => {
  const screens = [{ ...LAPTOP }, { x: 1920, y: 0, w: 1920, h: 1080, scale: 2, id: 'ext' }];
  const win = { x: 2000, y: 100, w: 200, h: 100, widths: [100, 100] };
  const out = layoutWindows([win], screens);
  assert.equal(out[0].scale, 2);
  assert.deepEqual(out[0].row.physical, [200, 200], '按目标屏比例整格化');
});

test('外接屏拔掉：挪回主屏前先切到主屏比例', () => {
  const laptop = { ...LAPTOP };
  const ext = { x: 1920, y: 0, w: 1920, h: 1080, scale: 2, id: 'ext' };
  const win = { id: 'tool', x: 2500, y: 200, w: 400, h: 300, widths: [100, 100] };
  // 拔掉之前
  assert.equal(layoutWindows([win], [laptop, ext])[0].scale, 2);
  // 拔掉之后：先算出主屏比例和主屏内的位置
  const after = rehomeWindows([win], [laptop]);
  assert.equal(after[0].scale, 1);
  // 位置被夹进主屏可见区
  assert.ok(after[0].bounds.x + after[0].bounds.w <= laptop.w);
  assert.ok(after[0].bounds.y + after[0].bounds.h <= laptop.h);
});

test('拔屏后重放两次布局相同', () => {
  const laptop = { ...LAPTOP };
  const ext = { x: 1920, y: 0, w: 1920, h: 1080, scale: 2, id: 'ext' };
  const wins = [{ id: 'tool', x: 2500, y: 200, w: 400, h: 300, widths: [100, 100] }];
  const a = rehomeWindows(wins, [laptop]);
  assert.deepEqual(a, rehomeWindows(wins, [laptop]));
  // 拔屏后哪怕单帧也已经是主屏比例，不会先按旧比例糊一下
  assert.equal(a[0].scale, 1);
  assert.equal(a[0].bounds.x + a[0].bounds.w <= laptop.w, true);
});
