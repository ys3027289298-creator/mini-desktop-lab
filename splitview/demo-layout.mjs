
// 「左栏挤成一条缝」复现与修复对照。三个数：存比例/存像素的漂移量、上下限、跨屏换算。
//
// 复现：窗口宽度 W 变化时，同样的「左栏 480px」在不同窗口里落到不同比例；
// 修复：存比例 0.4，窗口怎么变左右栏都按 0.4 分。
//
// 跑：node splitview/demo-layout.mjs

import {
  layout, ratioBounds, breakpoint, restore, resolveSaved,
  convertLeftPixels, saveLayout, replayLayout, layoutSnapshot,
  DEFAULT_ICON_WIDTH, DEFAULT_MIN_RIGHT,
} from './src/splitview.mjs';

const line = (s) => console.log(s);
const pct = (r) => `${(r * 100).toFixed(1)}%`;

// ── 1. 比例 vs 像素：窗口缩放漂移 ───────────────────────────────────────
line('== 1. 存比例 vs 存像素：窗口缩放时的左栏占比 ==');
line('窗口宽度 | 存比例 0.4 → 左栏 (%) | 存像素 480 → 左栏 (%) | 像素法右栏');
const widths = [1400, 1200, 1000, 800, 600, 300, 232, 220];
for (const W of widths) {
  const byRatio = layout(W, 0.4);
  const byPixel = layout(W, 480 / W);
  const rShown = byRatio.mode === 'single' ? '(单栏)' : pct(byRatio.ratio);
  const pShown = byPixel.mode === 'single' ? '(单栏)' : pct(byPixel.ratio);
  line(`${String(W).padStart(4)} | ${rShown.padStart(14)} | ${pShown.padStart(16)} | ${byPixel.right}${byPixel.clipped ? ' (裁切)' : ''}`);
}
line('结论：存比例时左栏占比恒为 40%（窗口窄到右栏最小宽度撑满时被上限夹住除外）；');
line('      存像素时窗口缩到 600，480px 已超过可用宽度上限 400，左栏被右栏最小宽度');
line('      卡在 400、右栏刚好 200 并开始裁切，占比被动变成 66.7%；同一像素值在 1400');
line('      宽时只占 34.3%。原逻辑正是这样让占比随窗口漂移、右栏一路被挤。\n');

// ── 2. 上下限 ───────────────────────────────────────────────────────────
line('== 2. 比例上下限（由图标位与右栏最小宽度定出）==');
const W = 1000;
const b = ratioBounds(W);
line(`图标位 = ${DEFAULT_ICON_WIDTH}px，右栏最小 = ${DEFAULT_MIN_RIGHT}px`);
line(`窗口 ${W}px：比例下限 = ${DEFAULT_ICON_WIDTH}/${W} = ${b.min.toFixed(3)}（${pct(b.min)}），上限 = 1 - ${DEFAULT_MIN_RIGHT}/${W} = ${b.max.toFixed(3)}`);
line(`断点 = 图标位 + 右栏最小 = ${breakpoint()}px（窗口窄于此值切单栏）`);
for (const drag of [0, 0.01, 0.032, 0.5, 0.9, 0.99, 1]) {
  const l = layout(W, drag);
  line(`拖到 ${pct(drag).padStart(6)} → 左 ${l.left}px / 右 ${l.right}px  比例 ${pct(l.ratio)}${l.clipped ? '  (右栏裁切)' : ''}`);
}
line('结论：拖到最左比例被夹在下限（不是 0），窗口再放大左栏不会消失；');
line('      拖到最右右栏停在最小宽度，超出部分裁切；两栏最小宽度之和 = 断点。\n');

// ── 3. 多屏缩放换算 ─────────────────────────────────────────────────────
line('== 3. 多屏：同一逻辑像素在不同缩放的屏上占用不同物理空间 ==');
line('保存左栏 400（逻辑 px） | 保存屏缩放 | 目标屏缩放 | 按像素换算后 | 按比例（参考）');
for (const [savedScale, targetScale] of [[2, 1], [1, 2], [2, 1.5], [1.5, 1], [1, 1]]) {
  const converted = convertLeftPixels(400, savedScale, targetScale);
  line(`${'400'.padStart(20)} | ${String(savedScale).padStart(10)}x | ${String(targetScale).padStart(10)}x | ${String(converted).padStart(12)}px | 400px（比例不变）`);
}
line('结论：物理尺寸 = 逻辑 × 缩放，换屏时按比例反向换算才不会错位；');
line('      直接按比例存则这一项自动消失。\n');

// ── 4. 取舍：比例+上下限 vs 布局预设 ─────────────────────────────────────
line('== 4. 两种做法对照 ==');
line('做法             | 灵活性 | 改造量 | 说明');
line('比例 + 上下限    | 高（任意拖） | 中（上下限 + 单栏断点 + 缩放换算） | 本实现，边界要处理');
line('布局预设         | 低（三档）   | 低（换档即可）                     | 简单，用户不能自由拖');
line('结论：按「用户是否需要精确还原」取舍——需要自由拖且跨设备还原 → 比例+上下限；');
line('      只需几档常用布局 → 预设。本次选前者。\n');

// ── 5. 可重放性 ─────────────────────────────────────────────────────────
line('== 5. 同一串缩放与拖拽重放两次 ==');
const steps = [
  { total: 1400, ratio: 0.4 }, { total: 1000, ratio: 0.4 },
  { total: 600, ratio: 0.4 }, { total: 220, ratio: 0.4 },
  { total: 1000, ratio: 0 }, { total: 1000, ratio: 1 },
];
const a = replayLayout(steps).map(layoutSnapshot);
const b2 = replayLayout(steps).map(layoutSnapshot);
line(`两次重放逐字段相同：${JSON.stringify(a) === JSON.stringify(b2)}`);
line(JSON.stringify(a, null, 0));
