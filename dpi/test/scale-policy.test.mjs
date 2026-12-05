
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scaleForWindow, sortScreens, screenKey, isPrimaryScreen, overlapArea,
  needsReflow, physicalSize, makeDragTrace, replayDrag, SCALE_STEP,
} from '../src/scale-policy.mjs';

const TWO = [
  { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true, id: 'laptop' },
  { x: 1920, y: 0, w: 2560, h: 1440, scale: 2, id: 'monitor' },
];

test('窗口整体在左屏取左屏比例', () => {
  assert.equal(scaleForWindow({ x: 500, y: 100, w: 800, h: 500 }, TWO).scale, 1);
});

test('窗口整体在右屏取右屏比例', () => {
  const r = scaleForWindow({ x: 2400, y: 100, w: 800, h: 500 }, TWO);
  assert.equal(r.scale, 2);
  assert.equal(r.source, 'center');
  assert.equal(r.screen.id, 'monitor');
});

test('窗口跨屏时按中心所在屏，而不是主屏', () => {
  // 中心 x = 1700 + 400 = 2100，落在右屏
  const r = scaleForWindow({ x: 1700, y: 100, w: 800, h: 500 }, TWO);
  assert.equal(r.scale, 2);
  assert.equal(r.screen.id, 'monitor');
});

test('跨屏但中心在左屏时取左屏', () => {
  // 中心 x = 1400 + 400 = 1800，仍在左屏（左屏右边界 1920）
  const r = scaleForWindow({ x: 1400, y: 100, w: 800, h: 500 }, TWO);
  assert.equal(r.scale, 1);
});

test('启动取主屏做全局比例在副屏上必错', () => {
  // 反例：启动时读主屏 1 倍，窗口拖到 2 倍副屏后仍然用 1
  const startupScale = scaleForWindow({ x: 500, y: 100, w: 800, h: 500 }, TWO).scale;
  const onMonitor = scaleForWindow({ x: 2400, y: 100, w: 800, h: 500 }, TWO).scale;
  assert.equal(startupScale, 1);
  assert.equal(onMonitor, 2);
  assert.ok(needsReflow(startupScale, onMonitor));
});

test('中心落在屏间空隙时取重叠面积最大的屏', () => {
  const gapped = [
    { x: 0, y: 0, w: 800, h: 600, scale: 1, id: 'a' },
    { x: 1200, y: 0, w: 800, h: 600, scale: 1.5, id: 'b' },
  ];
  // 窗口 x 800..1300，中心 1050 在空隙里；与 b 重叠 100×500，与 a 重叠 0
  const r = scaleForWindow({ x: 800, y: 0, w: 500, h: 500 }, gapped);
  assert.equal(r.scale, 1.5);
  assert.equal(r.source, 'overlap');
});

test('无屏时沿用上一次比例', () => {
  const r = scaleForWindow({ x: 0, y: 0, w: 100, h: 100 }, [], { fallback: 1.5 });
  assert.equal(r.scale, 1.5);
  assert.equal(r.source, 'fallback');
});

test('首次无屏且无兜底时用 1', () => {
  assert.equal(scaleForWindow({ x: 0, y: 0, w: 10, h: 10 }, []).scale, 1);
});

test('右边界是半开区间，中心恰在交界只归一块屏', () => {
  const screens = [
    { x: 0, y: 0, w: 100, h: 100, scale: 1, id: 'l' },
    { x: 100, y: 0, w: 100, h: 100, scale: 2, id: 'r' },
  ];
  const r = scaleForWindow({ x: 50, y: 20, w: 100, h: 20 }, screens); // 中心 x=100
  assert.equal(r.scale, 2);
  assert.equal(r.screen.id, 'r');
});

test('屏幕枚举顺序不影响结果', () => {
  const a = scaleForWindow({ x: 1700, y: 100, w: 800, h: 500 }, TWO);
  const b = scaleForWindow({ x: 1700, y: 100, w: 800, h: 500 }, [...TWO].reverse());
  assert.equal(a.scale, b.scale);
  assert.equal(a.screen.id, b.screen.id);
});

test('主屏优先排序，无 primary 时按原点所在屏', () => {
  const s = sortScreens([{ x: 100, y: 0, w: 50, h: 50, id: 'z' }, { x: -50, y: -50, w: 100, h: 100, id: 'a' }]);
  assert.equal(isPrimaryScreen(s[0]), true);
  assert.equal(s[0].id, 'a');
});

test('同一份配置两种枚举顺序产生同一 layout', () => {
  const layout = (screens) => sortScreens(screens).map(screenKey).join(',');
  const x = TWO.map((s) => ({ ...s }));
  const y = [...TWO].reverse().map((s) => ({ ...s }));
  assert.equal(layout(x), layout(y));
});

test('边相切不算重叠', () => {
  assert.equal(overlapArea({ x: 0, y: 0, w: 100, h: 100 }, { x: 100, y: 0, w: 100, h: 100 }), 0);
});

test('物理尺寸按比例并取整', () => {
  assert.equal(physicalSize(400, 1.5), 600);
  assert.equal(physicalSize(801, 1.25), 1001);
});

test('非法比例不触发重排', () => {
  assert.equal(needsReflow(1, 1), false);
  assert.equal(needsReflow(1, 1.0000000001), false);
  assert.equal(needsReflow(1, 1.5), true);
});

test('拖动轨迹端点是确定的', () => {
  const t = makeDragTrace({ fromX: 0, toX: 300, y: 10, w: 100, h: 100, frames: 4 });
  assert.deepEqual(t.map((p) => p.x), [0, 100, 200, 300]);
});

test('按中心现算：跨屏拖动没有旧比例帧', () => {
  const trace = makeDragTrace({ fromX: 500, toX: 2600, y: 100, w: 800, h: 500, frames: 120 });
  const r = replayDrag(trace, TWO, { mode: 'center' });
  assert.equal(r.staleFrames, 0);
  assert.equal(r.reflows, 1); // 只在真正换屏时重排一次
});

test('启动快照：跨屏拖动超过一半帧用错比例', () => {
  const trace = makeDragTrace({ fromX: 500, toX: 2600, y: 100, w: 800, h: 500, frames: 120 });
  const r = replayDrag(trace, TWO, { mode: 'startup' });
  assert.ok(r.staleFrames > trace.length / 2, `stale=${r.staleFrames}`);
});

test('防抖等到窗口停稳才更新，中间态仍有错比例帧', () => {
  const trace = makeDragTrace({ fromX: 500, toX: 2600, y: 100, w: 800, h: 500, frames: 120 });
  const r = replayDrag(trace, TWO, { mode: 'debounce', debounceMs: 500 });
  assert.ok(r.staleFrames > 0);
  assert.ok(r.staleFrames < replayDrag(trace, TWO, { mode: 'startup' }).staleFrames);
});

test('同一次跨屏拖动重放两次尺寸逐位相同', () => {
  const trace = makeDragTrace({ fromX: 500, toX: 2600, y: 100, w: 800, h: 500, frames: 120 });
  const a = replayDrag(trace, TWO, { mode: 'center' });
  const b = replayDrag(trace, TWO, { mode: 'center' });
  assert.deepEqual(a.sizes, b.sizes);
  assert.deepEqual(a.frames, b.frames);
});

test('拔屏回迁：窗口落到已拔掉的屏上时直接回主屏比例', () => {
  const remaining = [TWO[0]];
  const r = scaleForWindow({ x: 3000, y: 100, w: 800, h: 500 }, remaining, { fallback: 2 });
  assert.equal(r.scale, 1);
  assert.equal(r.source, 'primary');
});

test('一档缩放差常量为 0.25', () => {
  assert.equal(SCALE_STEP, 0.25);
});
