
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  placeContextMenu, screenForWindow, totalScale, toScreenPosition,
  toLogicalPosition, scaledMenuSize,
} from '../src/context-menu.mjs';

const SCREEN_1X = { x: 0, y: 0, w: 1920, h: 1080, scale: 1, id: 'laptop' };
const SCREEN_2X = { x: 1920, y: 0, w: 2560, h: 1440, scale: 2, id: 'monitor' };

// 光标在 (100,100) 打开一个 200×160 逻辑像素的菜单，1 倍屏
function placeAt(cursor, overrides = {}) {
  return placeContextMenu({
    cursor,
    menu: { width: 200, height: 160 },
    screens: [SCREEN_1X],
    window: { x: 0, y: 0, w: 1200, h: 800 },
    ...overrides,
  });
}

// ── 结论 1：坐标统一到物理像素，屏幕位置 = 逻辑位置 × 缩放比 ───────────────

test('1 倍屏：菜单左上角贴着光标', () => {
  const r = placeAt({ x: 100, y: 100 });
  assert.deepEqual(r.position, { x: 100, y: 100 });
  assert.deepEqual(r.size, { width: 200, height: 160 });
  assert.equal(r.scales.total, 1);
});

test('换算公式：屏幕位置 = 逻辑位置 × 缩放比', () => {
  assert.deepEqual(toScreenPosition({ x: 100, y: 50 }, 1.5), { x: 150, y: 75 });
  assert.deepEqual(toLogicalPosition({ x: 150, y: 75 }, 1.5), { x: 100, y: 50 });
});

test('1.5 倍屏：菜单物理尺寸按比例放大，位置也用物理像素', () => {
  const r = placeAt({ x: 100, y: 100 }, {
    screens: [{ x: 0, y: 0, w: 1920, h: 1080, scale: 1.5, id: 'laptop' }],
    window: { x: 0, y: 0, w: 1200, h: 800 },
  });
  // 200 × 1.5 = 300，160 × 1.5 = 240
  assert.deepEqual(r.size, { width: 300, height: 240 });
  assert.deepEqual(r.position, { x: 100, y: 100 });
  assert.equal(r.scales.interface, 1.5);
});

test('反例：菜单尺寸按逻辑像素、位置按物理像素——缩放后左上角仍然贴着光标，但右下角错位', () => {
  // 旧实现：位置 150 物理（光标 100 逻辑 × 1.5），菜单仍是 200×160 物理
  // 这里用「位置换算过、尺寸没换算」的旧式子做对照
  const screen = { x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 };
  const oldPos = toScreenPosition({ x: 100, y: 100 }, 1.5);
  assert.deepEqual(oldPos, { x: 150, y: 150 });
  // 用户看到菜单相对光标偏出去 50 物理像素，正好是 (1.5-1)×100
  assert.equal(oldPos.x - 100, 50);
  const fixed = placeAt({ x: 150, y: 150 }, { screens: [screen], window: { x: 0, y: 0, w: 1200, h: 800 } });
  // 统一到物理像素后，打开位置就是光标物理坐标本身
  assert.deepEqual(fixed.position, { x: 150, y: 150 });
});

test('非法光标或菜单返回失败而不是抛错', () => {
  assert.equal(placeContextMenu({ cursor: { x: NaN, y: 0 }, menu: { width: 1, height: 1 }, screens: [SCREEN_1X] }).ok, false);
  assert.equal(placeContextMenu({ cursor: { x: 0, y: 0 }, menu: { width: 0, height: 10 }, screens: [SCREEN_1X] }).ok, false);
  assert.equal(placeContextMenu({ cursor: { x: 0, y: 0 }, menu: { width: 10, height: 10 }, screens: [] }).reason, 'no_screen');
});

// ── 结论 2：靠边翻转，判断依据是缩放之后的尺寸够不够 ──────────────────────

test('右下都有空间：向右下展开', () => {
  const r = placeAt({ x: 100, y: 100 });
  assert.deepEqual(r.direction, { horizontal: 'right', vertical: 'down' });
  assert.equal(r.fits, true);
});

test('右侧放不下：向左展开，菜单右边缘贴光标', () => {
  // 光标距右边界 100 物理像素，菜单放宽到 300 物理像素
  const r = placeAt({ x: 1820, y: 100 }, { screens: [{ x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 }] });
  assert.equal(r.direction.horizontal, 'left');
  assert.equal(r.flipped.horizontal, true);
  assert.equal(r.position.x, 1820 - 300);
  assert.equal(r.fits, true);
});

test('下边放不下：向上展开，菜单底边贴光标', () => {
  const r = placeAt({ x: 100, y: 1000 });
  assert.equal(r.direction.vertical, 'up');
  assert.equal(r.position.y, 1000 - 160);
});

test('右下都放不下：左上同时翻转', () => {
  const r = placeAt({ x: 1900, y: 1050 });
  assert.deepEqual(r.direction, { horizontal: 'left', vertical: 'up' });
  assert.deepEqual(r.position, { x: 1900 - 200, y: 1050 - 160 });
  assert.equal(r.fits, true);
});

test('翻转判据用的是缩放后的尺寸：125% 下 200 宽的菜单实际占 250', () => {
  const screen = { x: 0, y: 0, w: 1920, h: 1080, scale: 1.25 };
  const near = placeContextMenu({
    cursor: { x: 1700, y: 100 }, menu: { width: 200, height: 160 }, screens: [screen],
    window: { x: 0, y: 0, w: 1200, h: 800 },
  });
  // 距右边 220 物理像素：按未缩放的 200 判定「放得下」，按缩放后的 250 判定「放不下」
  assert.equal(near.size.width, 250);
  assert.equal(near.direction.horizontal, 'left');
  assert.equal(near.position.x, 1700 - 250);
  assert.equal(near.fits, true);
});

test('两边都不够：夹进屏内并标记 clamped', () => {
  const r = placeAt({ x: 1000, y: 100 }, { menu: { width: 3000, height: 160 } });
  assert.equal(r.direction.horizontal, 'clamped');
  assert.equal(r.clamped.horizontal, true);
  assert.equal(r.position.x, 0);
  assert.equal(r.fits, false);
});

test('四周留出 padding 时剩余空间按 padding 之后算', () => {
  const r = placeAt({ x: 1800, y: 1000 }, { padding: 20 });
  assert.equal(r.direction.horizontal, 'left');
  assert.equal(r.direction.vertical, 'up');
  assert.equal(r.position.x, 1800 - 200);
  assert.equal(r.position.y, 1000 - 160);
});

// ── 结论 3：每次打开现算，缩放改了位置跟着改 ──────────────────────────────

test('同一光标位置：100% 与 150% 下菜单尺寸不同', () => {
  const at1 = placeAt({ x: 100, y: 100 });
  const at15 = placeAt({ x: 100, y: 100 }, {
    screens: [{ x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 }],
  });
  assert.deepEqual([at1.size.width, at1.size.height], [200, 160]);
  assert.deepEqual([at15.size.width, at15.size.height], [300, 240]);
});

test('150% 挪到靠近边缘，位置随比例重算而不是沿用上次结果', () => {
  const screen15 = { x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 };
  const a = placeAt({ x: 1700, y: 100 }, { screens: [screen15], window: { x: 0, y: 0, w: 1200, h: 800 } });
  // 300 宽放不下 → 向左
  assert.equal(a.direction.horizontal, 'left');
  assert.equal(a.position.x, 1700 - 300);
});

// ── 结论 4：多屏按「当前所在屏」取比例，不是打开时那块屏 ───────────────────

test('窗口中心在 2 倍屏：菜单按 2 倍算', () => {
  const r = placeContextMenu({
    cursor: { x: 2000, y: 100 },
    menu: { width: 200, height: 160 },
    screens: [SCREEN_1X, SCREEN_2X],
    window: { x: 2100, y: 100, w: 800, h: 600 },
  });
  assert.equal(r.screen.id, 'monitor');
  assert.equal(r.scales.interface, 2);
  assert.deepEqual(r.size, { width: 400, height: 320 });
});

test('窗口从 1 倍屏拖到 2 倍屏后重开菜单：比例换成 2', () => {
  const onLaptop = placeContextMenu({
    cursor: { x: 500, y: 100 }, menu: { width: 200, height: 160 },
    screens: [SCREEN_1X, SCREEN_2X], window: { x: 400, y: 100, w: 800, h: 600 },
  });
  const onMonitor = placeContextMenu({
    cursor: { x: 2500, y: 100 }, menu: { width: 200, height: 160 },
    screens: [SCREEN_1X, SCREEN_2X], window: { x: 2400, y: 100, w: 800, h: 600 },
  });
  assert.equal(onLaptop.scales.interface, 1);
  assert.equal(onMonitor.scales.interface, 2);
  assert.notDeepEqual(onLaptop.size, onMonitor.size);
});

test('窗口跨屏：中心落在哪块就用哪块的比例', () => {
  // 窗口 x=1500 w=800 → 中心 1900，仍在 1 倍屏
  const r = placeContextMenu({
    cursor: { x: 1600, y: 100 }, menu: { width: 200, height: 160 },
    screens: [SCREEN_1X, SCREEN_2X], window: { x: 1500, y: 100, w: 800, h: 600 },
  });
  assert.equal(r.scales.interface, 1);
  // 窗口再右移 200 → 中心 2100，落到 2 倍屏
  const r2 = placeContextMenu({
    cursor: { x: 1800, y: 100 }, menu: { width: 200, height: 160 },
    screens: [SCREEN_1X, SCREEN_2X], window: { x: 1700, y: 100, w: 800, h: 600 },
  });
  assert.equal(r2.scales.interface, 2);
});

test('窗口中心在屏间空隙：退到光标所在屏，再退到第一块屏', () => {
  const gapped = [
    { x: 0, y: 0, w: 800, h: 600, scale: 1, id: 'a' },
    { x: 1200, y: 0, w: 800, h: 600, scale: 2, id: 'b' },
  ];
  const byCursor = screenForWindow({ x: 900, y: 100, w: 200, h: 200 }, gapped, { fallbackPoint: { x: 1300, y: 100 } });
  assert.equal(byCursor.id, 'b');
  const fallback = screenForWindow({ x: 900, y: 100, w: 200, h: 200 }, gapped);
  assert.equal(fallback.id, 'a');
});

test('光标在归属屏之外时先夹进屏内，剩余空间不为负', () => {
  const r = placeContextMenu({
    cursor: { x: 100, y: 100 }, menu: { width: 200, height: 160 },
    screens: [SCREEN_1X, SCREEN_2X], window: { x: 2100, y: 100, w: 800, h: 600 },
  });
  assert.equal(r.screen.id, 'monitor');
  assert.deepEqual(r.anchor, { x: 1920, y: 100 });
  assert.ok(r.space.right >= 0);
  assert.ok(r.space.left >= 0);
});

// ── 结论 5：字体缩放与界面缩放是两件事，按叠加后的总比例算 ─────────────────

test('总比例 = 界面缩放 × 字体缩放', () => {
  assert.equal(totalScale(1.5, 1.25), 1.5 * 1.25);
  assert.equal(totalScale(2, 1), 2);
  assert.equal(totalScale(1.5), 1.5);
});

test('只调界面缩放：菜单跟着变', () => {
  const r = placeAt({ x: 100, y: 100 }, { screens: [{ x: 0, y: 0, w: 1920, h: 1080, scale: 1.25 }] });
  assert.deepEqual(r.size, { width: 250, height: 200 });
});

test('只调字体缩放：菜单同样跟着变，不是只看界面缩放', () => {
  const r = placeAt({ x: 100, y: 100 }, { fontScale: 1.5 });
  assert.deepEqual(r.size, { width: 300, height: 240 });
  assert.equal(r.scales.font, 1.5);
});

test('两项叠加：150% 界面 × 125% 字体 = 187.5%，菜单 200→375', () => {
  const screen = { x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 };
  const r = placeContextMenu({
    cursor: { x: 100, y: 100 }, menu: { width: 200, height: 160 }, screens: [screen],
    window: { x: 0, y: 0, w: 1200, h: 800 }, fontScale: 1.25,
  });
  assert.equal(r.scales.total, 1.875);
  assert.deepEqual(r.size, { width: 375, height: 300 });
});

test('叠加后靠边判定也按总比例后的尺寸', () => {
  const screen = { x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 };
  const r = placeContextMenu({
    cursor: { x: 1800, y: 100 }, menu: { width: 200, height: 160 }, screens: [screen],
    window: { x: 0, y: 0, w: 1200, h: 800 }, fontScale: 1.25,
  });
  assert.equal(r.direction.horizontal, 'left');
  assert.equal(r.position.x, 1800 - 375);
});

test('非法缩放按 1 处理', () => {
  assert.equal(totalScale(0, 1.5), 1.5);
  assert.equal(totalScale(NaN, 2), 2);
  assert.deepEqual(scaledMenuSize({ width: 100, height: 50 }, NaN), { width: 100, height: 50 });
});

test('逻辑位置反算：物理位置 / 总比例', () => {
  const r = placeAt({ x: 100, y: 100 }, { screens: [{ x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 }], fontScale: 2 });
  const s = r.scales.total;
  assert.ok(Math.abs(r.logicalPosition.x * s - r.position.x) < 1e-9);
  assert.ok(Math.abs(r.logicalPosition.y * s - r.position.y) < 1e-9);
});
