
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  columns, positionAt, collides, resolve, clamp,
  columnFromAbsolute, toRelativeX, fromRelativeX, toRelativeSpan, fromRelativeSpan,
  toRelativeCard, toRelativeLayout, projectCard, projectLayout,
  collisionPairs, hasCollision, resolveCollisions,
  rowsForHeight, heightForRows, usedRows, isScalable, frequencyOf, rankByFrequency,
  retainByFrequency, compactCard, scaleCard, fitToRows, fitHeight,
  overlapArea, screenByArea, columnsForWindow, layoutContext, relayoutReason,
  shouldRelayout, planDashboard, replayDashboard, dashboardSnapshot,
} from '../src/grid.mjs';

test('宽屏多列', () => {
  assert.ok(columns(1200) >= 4);
});
test('窄屏至少一列', () => {
  assert.equal(columns(100), 1);
});
test('列数随宽度单调', () => {
  assert.ok(columns(1600) >= columns(800));
});
test('超小最小宽度不至于零列', () => {
  assert.equal(columns(100, { minWidth: 0 }), 1);
});
test('首项在原点', () => {
  assert.deepEqual([positionAt(0, 3).x, positionAt(0, 3).y], [0, 0]);
});
test('第二项换列', () => {
  assert.equal(positionAt(1, 3).col, 1);
});
test('整行后换行', () => {
  assert.equal(positionAt(3, 3).row, 1);
});
test('同行不碰撞', () => {
  assert.equal(collides({ col: 0, row: 0, span: 1 }, { col: 1, row: 0, span: 1 }), false);
});
test('同位置碰撞', () => {
  assert.equal(collides({ col: 0, row: 0, span: 1 }, { col: 0, row: 0, span: 1 }), true);
});
test('跨列重叠碰撞', () => {
  assert.equal(collides({ col: 0, row: 0, span: 2 }, { col: 1, row: 0, span: 1 }), true);
});
test('重排把冲突项下推', () => {
  const r = resolve([{ id: 1, col: 0, row: 0, span: 1 }, { id: 2, col: 0, row: 0, span: 1 }]);
  assert.equal(r[1].row, 1);
});
test('不冲突的保持原位', () => {
  const r = resolve([{ id: 1, col: 0, row: 0, span: 1 }, { id: 2, col: 1, row: 0, span: 1 }]);
  assert.equal(r[1].row, 0);
});
test('超出列数的夹回', () => {
  assert.equal(clamp({ col: 9, span: 1 }, 3).col, 2);
});
test('跨列数超过总列数时收缩', () => {
  assert.equal(clamp({ col: 0, span: 5 }, 3).span, 3);
});

// ---------- 相对位置存储 ----------

test('原式：列号等于绝对位置除以列数取整', () => {
  assert.equal(columnFromAbsolute(7, 3), 2);
  assert.equal(columnFromAbsolute(6, 3), 2);
  assert.equal(columnFromAbsolute(0, 4), 0);
  assert.equal(columnFromAbsolute(NaN, 3), 0);
  // 非法列数安全回退为 1 列，不产生 Infinity/NaN
  assert.equal(columnFromAbsolute(99, 0), 99);
});

test('相对横坐标与宽度分数同列数往返无损', () => {
  for (const col of [0, 1, 2]) {
    const rx = toRelativeX(col, 3);
    assert.equal(fromRelativeX(rx, 3, 1), col);
  }
  assert.equal(toRelativeSpan(2, 4), 0.5);
  assert.equal(fromRelativeSpan(0.5, 4), 2);
});

test('相对位置在列数变化后保持锚点，不再把第二列漂到第三列', () => {
  // 旧网格 3 列时第二列（col=1）的卡，迁移为 rx=1/3
  const card = toRelativeCard({ id: 'a', col: 1, row: 0, span: 1 }, { fromCols: 3 });
  assert.ok(Math.abs(card.rx - 1 / 3) < 1e-12);
  assert.equal(card.rw, 1 / 3);
  assert.equal('col' in card, false);
  assert.equal('span' in card, false);
  // 新网格 5 列：左缘仍在约 1/3 处 -> col=1
  assert.equal(projectCard(card, 5).col, 1);
  // 新网格 8 列：映射到 col=2，但 col/cols 仍贴近 rx（相对含义不变）
  const p8 = projectCard(card, 8);
  assert.equal(p8.col, 2);
  assert.ok(Math.abs(p8.col / 8 - card.rx) < 1 / 8 + 1e-9);
});

test('对照：旧的绝对槽位映射在列数变化时确实会漂移', () => {
  // 同一一维绝对槽位 7：3 列时 col=1（第二列），5 列时 col=2（第三列）
  assert.equal(7 % 3, 1);
  assert.equal(7 % 5, 2);
  // 改成相对分数后，3 列与 5 列下都落在分数锚点对应的格
  const rel = { id: 'x', rx: toRelativeX(1, 3), rw: 1 / 3 };
  assert.equal(projectCard(rel, 3).col, 1);
  assert.equal(projectCard(rel, 5).col, 1);
});

test('整板迁移与投影', () => {
  const stored = toRelativeLayout([
    { id: 'a', col: 0, row: 0, span: 2 },
    { id: 'b', col: 2, row: 0, span: 1 },
  ], 4);
  assert.equal(stored[0].rx, 0);
  assert.equal(stored[0].rw, 0.5);
  const projected = projectLayout(stored, 8);
  assert.equal(projected[0].col, 0);
  assert.equal(projected[0].span, 4);
  assert.equal(projected[1].col, 4);
  assert.equal(projected[1].span, 2);
  assert.equal(projected[0]._index, 0);
});

test('旧绝对记录投影仍走 clamp 兼容路径', () => {
  const p = projectCard({ id: 'old', col: 9, span: 1 }, 3);
  assert.equal(p.col, 2);
  assert.equal(p.relative, false);
});

// ---------- 碰撞检测与重排 ----------

test('碰撞对枚举与判定一致', () => {
  const items = [
    { id: 1, col: 0, row: 0, span: 1 },
    { id: 2, col: 0, row: 0, span: 1 },
    { id: 3, col: 1, row: 0, span: 1 },
  ];
  assert.equal(hasCollision(items), true);
  assert.deepEqual(collisionPairs(items), [[1, 2]]);
  assert.equal(resolveCollisions, resolve);
});

test('相对投影造成同格时，管线把后放的下推且最终无碰撞', () => {
  const r = planDashboard([
    { id: 'a', rx: 0, rw: 0.25, row: 0 },
    { id: 'b', rx: 0, rw: 0.25, row: 0 },
    { id: 'c', rx: 0, rw: 0.25, row: 0 },
  ], { cols: 4 });
  assert.equal(collisionPairs(r.cards).length, 0);
  assert.deepEqual(r.cards.map((c) => c.row), [0, 1, 2]);
  assert.deepEqual(r.keptIds, ['a', 'b', 'c']);
});

test('纵向跨度 rowSpan 参与碰撞', () => {
  // 高卡占 3 行，同列的普通卡必须被推到第 3 行之后
  const r = resolve([
    { id: 'tall', col: 0, row: 0, span: 1, rowSpan: 3 },
    { id: 'short', col: 0, row: 0, span: 1 },
  ]);
  const short = r.find((c) => c.id === 'short');
  assert.equal(short.row, 3);
});

// ---------- 行数预算与一屏适配 ----------

test('视口高度反推行数（纵向 columns）', () => {
  assert.equal(rowsForHeight(1080), 5);
  assert.equal(rowsForHeight(1064), 5);
  assert.equal(rowsForHeight(100), 1);
  assert.equal(heightForRows(3), 3 * 200 + 2 * 16);
  assert.equal(usedRows([{ row: 2, span: 2 }]), 4);
});

test('超出行数时按使用频率保留高频卡', () => {
  const r = planDashboard([
    { id: 'low1', rx: 0, rw: 0.25, frequency: 1 },
    { id: 'hi1', rx: 0, rw: 0.25, frequency: 90 },
    { id: 'low2', rx: 0, rw: 0.25, frequency: 2 },
    { id: 'hi2', rx: 0, rw: 0.25, frequency: 80 },
    { id: 'mid', rx: 0, rw: 0.25, frequency: 50 },
    { id: 'low3', rx: 0, rw: 0.25, frequency: 3 },
  ], { cols: 4, maxRows: 2 });
  assert.equal(r.fits, true);
  assert.equal(r.rowsUsed, 2);
  assert.equal(r.strategy, 'retain');
  assert.deepEqual([...r.keptIds].sort(), ['hi1', 'hi2']);
  assert.deepEqual(r.hiddenIds.sort(), ['low1', 'low2', 'low3', 'mid']);
  assert.equal(collisionPairs(r.cards).length, 0);
});

test('频率相同时按存储顺序稳定取舍', () => {
  const r = planDashboard([
    { id: 'first', rx: 0, rw: 0.25, frequency: 5 },
    { id: 'second', rx: 0, rw: 0.25, frequency: 5 },
    { id: 'third', rx: 0, rw: 0.25, frequency: 5 },
  ], { cols: 4, maxRows: 2 });
  assert.deepEqual(r.hiddenIds, ['third']);
  assert.deepEqual(r.keptIds, ['first', 'second']);
});

test('rankByFrequency 与 retainByFrequency', () => {
  const items = [{ id: 'a', frequency: 1 }, { id: 'b', frequency: 9 }, { id: 'c', frequency: 5 }];
  assert.deepEqual(rankByFrequency(items).map((c) => c.id), ['b', 'c', 'a']);
  assert.deepEqual(retainByFrequency(items, 2).map((c) => c.id), ['b', 'c']);
  assert.equal(frequencyOf({ usage: 3 }), 3);
  assert.equal(frequencyOf({}), 0);
});

test('可缩放的图表卡先压缩纵向跨度，不隐藏', () => {
  const r = planDashboard([
    { id: 'chart', col: 0, row: 0, span: 1, rowSpan: 3, kind: 'chart', scalable: true },
    { id: 'list', col: 0, row: 0, span: 1, kind: 'list', scalable: false },
  ], { cols: 1, maxRows: 3 });
  assert.equal(r.fits, true);
  assert.deepEqual(r.hiddenIds, []);
  assert.deepEqual(r.shrunkIds, ['chart']);
  assert.equal(r.strategy, 'shrink');
  assert.equal(r.cards.find((c) => c.id === 'chart').rowSpan, 2);
  assert.equal(collisionPairs(r.cards).length, 0);
});

test('不可缩放的列表卡不能压缩，超行时走频率保留', () => {
  const r = planDashboard([
    { id: 'l1', rx: 0, rw: 1, kind: 'list' },
    { id: 'l2', rx: 0, rw: 1, kind: 'list' },
    { id: 'l3', rx: 0, rw: 1, kind: 'list' },
  ], { cols: 1, maxRows: 2 });
  assert.equal(r.strategy, 'retain');
  assert.deepEqual(r.shrunkIds, []);
  assert.deepEqual(r.hiddenIds, ['l3']);
  assert.equal(r.fits, true);
});

test('isScalable 按内容类型与显式标记判定', () => {
  assert.equal(isScalable({ kind: 'chart' }), true);
  assert.equal(isScalable({ kind: 'bar-chart' }), true);
  assert.equal(isScalable({ kind: 'sparkline' }), true);
  assert.equal(isScalable({ kind: 'list' }), false);
  assert.equal(isScalable({ kind: 'table' }), false);
  assert.equal(isScalable({ kind: 'timeline' }), false);
  assert.equal(isScalable({ kind: 'unknown' }), false);
  assert.equal(isScalable({ kind: 'chart', scalable: false }), false);
  assert.equal(isScalable({ kind: 'list', scalable: true }), true);
});

test('compactCard 与 scaleCard', () => {
  const c = compactCard({ id: 'x', span: 1, rowSpan: 4, kind: 'chart' });
  assert.equal(c.rowSpan, 3);
  assert.equal(c.compacted, true);
  const s = scaleCard({ id: 'x' }, 0.5);
  assert.equal(s.scale, 0.5);
  assert.equal(s.scaled, true);
  // 缩放比夹在 (0,1]
  assert.equal(scaleCard({}).scale, 1);
});

test('fitToRows 直接入口返回保留与压缩决策', () => {
  const placed = resolve([
    { id: 1, col: 0, row: 0, span: 1 },
    { id: 2, col: 0, row: 0, span: 1 },
    { id: 3, col: 0, row: 0, span: 1 },
  ]);
  const f = fitToRows(placed, { maxRows: 2 });
  assert.equal(f.fits, true);
  assert.equal(f.rowsUsed, 2);
  assert.equal(f.hiddenIds.length, 1);
  assert.equal(collisionPairs(f.cards).length, 0);
});

test('fitHeight 只压缩可缩放卡片', () => {
  const cards = [
    { id: 'chart', col: 0, row: 0, span: 1, kind: 'chart' },
    { id: 'list', col: 0, row: 1, span: 1, kind: 'list' },
  ];
  const f = fitHeight(cards, 200); // 自然高 2*200+16=416
  assert.equal(f.fits, false); // 受 minScale=0.5 下限约束
  assert.ok(f.scale < 1);
  assert.equal(f.cards[0].scale < 1, true);
  assert.equal(f.cards[1].scale, undefined); // 列表不缩放
});

// ---------- 多屏面积选择与重排触发 ----------

const twoScreens = [
  { id: 'left', x: 0, y: 0, w: 1200, h: 1080 },
  { id: 'right', x: 1200, y: 0, w: 1920, h: 1080 },
];

test('多屏按窗口重叠面积最大的屏选屏', () => {
  // 窗口 1000..1800：左屏重叠 200 宽，右屏重叠 600 宽 -> 右屏
  const win = { x: 1000, y: 0, w: 800, h: 1080 };
  assert.equal(screenByArea(win, twoScreens).id, 'right');
  assert.equal(overlapArea(win, twoScreens[0]), 200 * 1080);
  assert.equal(overlapArea(win, twoScreens[1]), 600 * 1080);
  // 列数按面积最大屏（1920）算，而不是左屏 1200
  assert.equal(columnsForWindow(win, twoScreens), columns(1920));
  assert.equal(columnsForWindow(win, twoScreens), 7);
  // 大部分面积在左屏时选左屏
  assert.equal(screenByArea({ x: 200, y: 0, w: 800, h: 1080 }, twoScreens).id, 'left');
  assert.equal(columnsForWindow({ x: 200, y: 0, w: 800, h: 1080 }, twoScreens), columns(1200));
});

test('面积并列时确定性地取第一块屏', () => {
  const eq = [
    { id: 'a', x: 0, y: 0, w: 100, h: 100 },
    { id: 'b', x: 100, y: 0, w: 100, h: 100 },
  ];
  assert.equal(screenByArea({ x: 50, y: 0, w: 100, h: 100 }, eq).id, 'a');
});

test('跨屏拖动即使窗口尺寸不变也触发重排（反例回归）', () => {
  const prev = { window: { x: 200, y: 0, w: 800, h: 600 }, screens: twoScreens };
  const next = { window: { x: 1500, y: 0, w: 800, h: 600 }, screens: twoScreens };
  const reason = relayoutReason(prev, next);
  assert.ok(reason.includes('screen'));
  assert.ok(reason.includes('columns'));
  assert.equal(shouldRelayout(prev, next), true);
});

test('纯宽度变化触发；同一主导屏内移动不触发；完全相同不触发', () => {
  assert.ok(relayoutReason({ width: 1200 }, { width: 1920 }).includes('columns'));
  const prev = { window: { x: 200, y: 0, w: 800, h: 600 }, screens: twoScreens };
  assert.equal(relayoutReason(prev, { ...prev, window: { ...prev.window } }), null);
  const a = { window: { x: 300, y: 0, w: 400, h: 400 }, screens: twoScreens };
  const b = { window: { x: 350, y: 0, w: 400, h: 400 }, screens: twoScreens };
  assert.equal(relayoutReason(a, b), null);
});

test('layoutContext 给出面积主导屏与对应列数', () => {
  const ctx = layoutContext({ window: { x: 1000, y: 0, w: 800, h: 1080 }, screens: twoScreens });
  assert.equal(ctx.screenKey, 'id:right');
  assert.equal(ctx.cols, 7);
});

test('planDashboard 接收 window+screens 时按面积屏定列数', () => {
  const r = planDashboard(
    [{ id: 'a', rx: 0, rw: 1 / 7 }],
    { window: { x: 1000, y: 0, w: 800, h: 1080 }, screens: twoScreens },
  );
  assert.equal(r.screen.id, 'right');
  assert.equal(r.cols, 7);
});

// ---------- 端到端与确定性 ----------

test('换显示器场景：相对存储 + 碰撞 + 行数预算一条龙', () => {
  const stored = [
    { id: 'chart1', rx: 0, rw: 0.5, kind: 'chart', frequency: 100 },
    { id: 'list1', rx: 0.5, rw: 0.5, kind: 'list', frequency: 80 },
    { id: 'chart2', rx: 0, rw: 0.5, kind: 'chart', frequency: 10 },
    { id: 'list2', rx: 0.5, rw: 0.5, kind: 'list', frequency: 5 },
    { id: 'card3', rx: 0, rw: 0.25, frequency: 40 },
    { id: 'card4', rx: 0.25, rw: 0.25, frequency: 30 },
    { id: 'card5', rx: 0.5, rw: 0.25, frequency: 20 },
    { id: 'card6', rx: 0.75, rw: 0.25, frequency: 15 },
  ];
  const seq = [
    { width: 1200, height: 900 },
    { window: { x: 200, y: 0, w: 1200, h: 900 }, screens: twoScreens },
    { window: { x: 1500, y: 0, w: 1200, h: 900 }, screens: twoScreens },
    { width: 2560, height: 1440 },
  ];
  const run1 = replayDashboard(stored, seq).map(dashboardSnapshot);
  const run2 = replayDashboard(stored, seq).map(dashboardSnapshot);
  assert.deepEqual(run1, run2); // 同一串重放两次布局完全一致
  for (const snap of run1) {
    assert.equal(snap.fits, true); // 每一屏都满足行数预算（一屏放得下）
  }
  assert.notEqual(run1[1].cols, run1[2].cols); // 拖到另一块面积主导屏后列数变化
  // 任何一帧最终布局都无碰撞
  for (const ctx of seq) {
    const r = planDashboard(stored, ctx);
    assert.equal(collisionPairs(r.cards).length, 0);
  }
});
