
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampToScreen,
  restoreBounds,
  restoreLayout,
  captureLayoutState,
  sortScreens,
  mapRelativeCenter,
  resolveRestoreTarget,
} from '../src/window.mjs';

const DUAL = [
  { x: 0, y: 0, w: 1920, h: 1080, primary: true },
  { x: 1920, y: 0, w: 1920, h: 1080 },
];

test('屏幕顺序被打乱时恢复结果完全一致', () => {
  const saved = { x: 0, y: 100, w: 3840, h: 200 }; // 跨两屏宽条
  const expected = restoreBounds(saved, DUAL);
  for (let i = 0; i < 50; i++) {
    const shuffled = [...DUAL].sort(() => (i % 2 ? 1 : -1));
    assert.deepEqual(restoreBounds(saved, shuffled), expected);
  }
});

test('跨两屏宽条：不算无交集，夹到主屏并缩宽', () => {
  const r = restoreBounds({ x: 0, y: 100, w: 3840, h: 200 }, DUAL);
  assert.deepEqual(r, { x: 0, y: 100, w: 1920, h: 200 });
});

test('宽条在拔外接屏后同样夹回主屏', () => {
  const r = restoreBounds({ x: 0, y: 100, w: 3840, h: 200 }, [DUAL[0]]);
  assert.equal(r.w, 1920);
  assert.ok(r.x >= 0 && r.x + r.w <= 1920);
  assert.ok(r.y >= 0 && r.y + r.h <= 1080);
});

test('窗口在已拔掉的屏上：无交集回主屏并按式子夹取', () => {
  const saved = { x: 3000, y: 100, w: 400, h: 300 };
  const r = restoreBounds(saved, [DUAL[0]]);
  // x 夹到 [0, 1920-400] = 1520
  assert.equal(r.x, 1520);
  assert.equal(r.y, 100);
  assert.deepEqual(r, { x: 1520, y: 100, w: 400, h: 300 });
});

test('夹取式子：宽先夹到屏宽，x/y 各自夹进合法区间', () => {
  const r = clampToScreen({ x: 9999, y: -80, w: 5000, h: 400 }, { x: 0, y: 0, w: 1920, h: 1080 });
  assert.equal(r.w, 1920);
  assert.equal(r.x, 0); // Sw - w' = 0
  assert.equal(r.y, 0); // 负 y 归零
});

test('非原点屏：夹取在目标屏局部坐标系进行再换回全局', () => {
  // 副屏原点 (1920,0)，窗口保存值落在副屏右侧外面
  const r = clampToScreen({ x: 2500, y: 0, w: 400, h: 300 }, DUAL[1]);
  // 局部 x=580，合法上界 1920-400=1520 → 不变；全局 x=2500
  assert.equal(r.x, 2500);
  const r2 = clampToScreen({ x: 3600, y: 0, w: 400, h: 300 }, DUAL[1]);
  // 局部 1680 > 1520 → 夹到 1520 → 全局 3440（右缘 3840）
  assert.equal(r2.x, 3440);
  assert.equal(r2.x + r2.w, 3840);
});

test('只与副屏相交时确定性落到副屏', () => {
  const saved = { x: 2100, y: 100, w: 400, h: 300 };
  const r1 = restoreBounds(saved, DUAL);
  const r2 = restoreBounds(saved, [...DUAL].reverse());
  assert.deepEqual(r1, r2);
  assert.equal(r1.x, 2100); // 副屏内不变
  assert.ok(r1.x >= 1920 && r1.x + r1.w <= 3840);
});

test('sortScreens 不修改原数组且结果稳定', () => {
  const input = [...DUAL].reverse();
  const snapshot = input.map((s) => ({ ...s }));
  const a = sortScreens(input);
  const b = sortScreens(input);
  assert.deepEqual(a, b);
  assert.deepEqual(input, snapshot);
  assert.equal(a[0].x, 0); // 主屏在最前
});

test('resolveRestoreTarget 无交集原因标记', () => {
  const t = resolveRestoreTarget({ x: 9000, y: 0, w: 100, h: 100 }, DUAL);
  assert.equal(t.reason, 'no-intersection-primary');
  assert.equal(t.target.x, 0);
});

test('相对中心策略：主屏几何不变时是恒等映射', () => {
  const saved = { x: 123, y: 77, w: 400, h: 300 };
  const m = mapRelativeCenter(saved, DUAL[0], DUAL[0]);
  assert.deepEqual(m, saved);
});

test('相对中心策略：主屏换尺寸后按比例跟随，绝对策略不跟随', () => {
  const saved = { x: 1560, y: 780, w: 400, h: 300 }; // FHD 主屏右下角
  const fhd = { x: 0, y: 0, w: 1920, h: 1080 };
  const qhd = { x: 0, y: 0, w: 2560, h: 1440 };
  const rel = mapRelativeCenter(saved, fhd, qhd);
  const abs = { ...saved };
  // 绝对坐标在 QHD 上仍在屏内（本例），但相对映射把中心放到比例对应位置
  assert.ok(rel.x + rel.w <= qhd.w);
  assert.ok(rel.y + rel.h <= qhd.h);
  assert.notDeepEqual(rel, abs);
  // 缩回小屏时相对映射把窗口拉回可见区附近
  const small = { x: 0, y: 0, w: 1366, h: 768 };
  const relSmall = mapRelativeCenter(saved, fhd, small);
  assert.ok(relSmall.x < saved.x);
});

test('restoreLayout 两种策略都经过统一夹取且确定', () => {
  const state = { bounds: { x: 3000, y: 100, w: 400, h: 300 } };
  const a1 = restoreLayout({ ...state, strategy: 'absolute' }, [DUAL[0]]);
  const a2 = restoreLayout({ ...state, strategy: 'absolute' }, [DUAL[0]]);
  assert.deepEqual(a1, a2);
  assert.equal(a1.x + a1.w, 1920);
  const r1 = restoreLayout(
    { bounds: { x: 100, y: 100, w: 400, h: 300 }, savePrimary: DUAL[0], strategy: 'relative-center' },
    [DUAL[0]],
  );
  assert.deepEqual(r1, { x: 100, y: 100, w: 400, h: 300 });
});

test('无屏幕返回 null', () => {
  assert.equal(restoreBounds({ x: 0, y: 0, w: 1, h: 1 }, []), null);
  assert.equal(restoreLayout({ bounds: { x: 0, y: 0, w: 1, h: 1 } }, []), null);
});

test('captureLayoutState 同拓扑往返逐像素一致，换大屏按相对策略跟随', () => {
  const saved = { x: 1500, y: 700, w: 400, h: 300 }; // 完全在 FHD 屏内（右缘 1900、下缘 1000）
  const fhd = [{ x: 0, y: 0, w: 1920, h: 1080, primary: true }];
  const state = captureLayoutState(saved, fhd);
  assert.equal(state.strategy, 'relative-center');
  assert.ok(state.savePrimary && state.savePrimary.w === 1920);
  assert.deepEqual(restoreLayout(state, fhd), saved);
  const qhd = [{ x: 0, y: 0, w: 2560, h: 1440, primary: true }];
  const moved = restoreLayout(state, qhd);
  assert.ok(moved.x >= 0 && moved.y >= 0);
  assert.ok(moved.x + moved.w <= 2560 && moved.y + moved.h <= 1440);
  assert.notDeepEqual(moved, saved);
});

test('旧存档只有 bounds：默认相对策略无 savePrimary 时安全退化为夹取', () => {
  const r = restoreLayout(
    { bounds: { x: 3000, y: 100, w: 400, h: 300 } },
    [{ x: 0, y: 0, w: 1920, h: 1080, primary: true }],
  );
  assert.equal(r.x, 1520);
  assert.equal(r.x + r.w, 1920);
});
