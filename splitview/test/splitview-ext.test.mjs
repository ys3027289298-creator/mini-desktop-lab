
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ratioBounds, clampRatio, layout, breakpoint, snapshotKey, layoutSnapshot,
  saveLayout, resolveSaved, convertLeftPixels, replayLayout, restore,
  DEFAULT_ICON_WIDTH, DEFAULT_MIN_RIGHT, ICON_SIZE_TIERS, PRESETS,
} from '../src/splitview.mjs';

// ── 结论 1：存比例不存像素 ────────────────────────────────────────────────

test('比例存法：窗口从 1200 缩到 900，左右栏仍按同一比例分配', () => {
  const wide = layout(1200, 0.4);
  const narrow = layout(900, 0.4);
  assert.deepEqual([wide.left, wide.right], [480, 720]);
  assert.deepEqual([narrow.left, narrow.right], [360, 540]);
  assert.ok(Math.abs(wide.ratio - narrow.ratio) < 1e-9);
});

test('反例：纯像素存法在窗口缩小时右栏被压到最小宽度并裁切', () => {
  // 保存了 480px 的左栏；窗口缩到 600 再按像素还原
  const px = layoutFromPixelsForTest(600, 480);
  // 480/600 = 0.8 的比例已被右栏最小宽度夹到 0.667，右栏停在 200 并裁切
  assert.equal(px.ratio, (600 - DEFAULT_MIN_RIGHT) / 600);
  assert.equal(px.clipped, true);
  // 同一份像素值在宽窗口里占比完全不同，说明像素存法随窗口漂移
  assert.equal(layoutFromPixelsForTest(1400, 480).ratio, 480 / 1400);
  // 而按比例保存的记录在 600 宽时仍是 0.4
  const ratio = resolveSaved({ ratio: 0.4 }, 600, { minRight: 200 }).ratio;
  assert.ok(Math.abs(ratio - 0.4) < 1e-9);
  assert.equal(resolveSaved({ ratio: 0.4 }, 600, { minRight: 200 }).clipped, false);
});

function layoutFromPixelsForTest(total, leftPx) {
  // 与 src 的 layoutFromPixels 同式：ratio = leftPx / total，再受上下限
  return layout(total, leftPx / total);
}

// ── 结论 2：比例上下限 ────────────────────────────────────────────────────

test('下限由「左栏至少一个图标」定出', () => {
  assert.equal(DEFAULT_ICON_WIDTH, 32);
  const b = ratioBounds(1000);
  assert.equal(b.min, 32 / 1000);
  assert.equal(b.breakpoint, 232);
});

test('上限由「右栏最小宽度」定出', () => {
  const b = ratioBounds(1000);
  assert.equal(b.max, 1 - 200 / 1000);
});

test('拖到最左：比例被夹在下限，不会变成 0', () => {
  assert.equal(clampRatio(1000, 0), 0.032);
  const l = layout(1000, 0);
  assert.equal(l.left, 32);
  // 比例下限随窗口宽度走，但像素地板固定在一个图标位：
  // 窗口放大后仍是 32（32/1600 = 0.02 高于 0），不会变成 0
  assert.equal(layout(1600, 0).left, 32);
  assert.equal(layout(800, 0).left, 32);
  // 拖到下限时保存的是「当前窗口下的下限比例」，下次按比例还原会等比放大
  assert.equal(resolveSaved({ ratio: clampRatio(1000, 0) }, 1600).left, 51);
});

test('拖到最右：比例被夹在上限，右栏保留最小宽度', () => {
  const l = layout(1000, 1);
  assert.equal(l.right, 200);
});

test('非法比例（NaN）按下限处理，不产生 NaN 布局', () => {
  const l = layout(1000, NaN);
  assert.equal(l.left, 32);
  assert.ok(Number.isFinite(l.ratio));
});

// ── 结论 2b：窄到断点切单栏 ──────────────────────────────────────────────

test('断点 = 两栏最小宽度之和', () => {
  assert.equal(breakpoint(), 232);
  assert.equal(breakpoint({ iconWidth: 48, minRight: 240 }), 288);
});

test('窄到断点切单栏：隐藏左栏，右栏占满', () => {
  const l = layout(220, 0.4);
  assert.equal(l.mode, 'single');
  assert.equal(l.hidden, 'left');
  assert.equal(l.right, 220);
});

test('窗口稍变宽就回到两栏，比例不被单栏状态污染', () => {
  const single = layout(220, 0.4);
  const narrowTwo = layout(300, 0.4); // 刚过断点：右栏只能 100，比例被压到 max=1/3
  const roomy = layout(400, 0.4);
  assert.equal(single.mode, 'single');
  assert.equal(narrowTwo.mode, 'two');
  assert.equal(narrowTwo.ratio, 1 / 3);
  assert.equal(narrowTwo.clipped, true);
  assert.equal(roomy.ratio, 0.4); // 空间够了，原比例完整保留
  assert.equal(restore({ ratio: 0.4 }, 220).mode, 'single');
  assert.equal(restore({ ratio: 0.4 }, 220).ratio, 0.4); // 保存的原比例不丢
});

test('单栏还原不带出 ratio=0，窗口变宽后自动恢复两栏', () => {
  // 断点 232；230 宽切单栏
  const single = restore({ ratio: 0.35 }, 230);
  assert.equal(single.mode, 'single');
  assert.equal(single.ratio, 0.35); // 不是 layout 的 0
  // 同一个保存记录，窗口变宽后原比例生效
  const wide = restore({ ratio: 0.35 }, 1000);
  assert.equal(wide.mode, 'two');
  assert.equal(wide.left, 350);
  assert.equal(wide.restored, true);
});

test('断点边界：232 整是单栏还是两栏', () => {
  assert.equal(layout(231, 0.4).mode, 'single');
  assert.equal(layout(232, 0.4).mode, 'two');
  assert.equal(layout(232, 0.4).left, DEFAULT_ICON_WIDTH); // 下限撑满
  assert.equal(layout(232, 0.4).right, DEFAULT_MIN_RIGHT);
});

test('两栏但窗口很窄：右栏停在最小宽度并标记裁切', () => {
  const l = layout(300, 0.9);
  assert.equal(l.mode, 'two');
  assert.equal(l.right, 200);
  assert.equal(l.clipped, true);
});

// ── 结论 3：多屏缩放换算 ─────────────────────────────────────────────────

test('跨屏按缩放比换算：物理尺寸不变', () => {
  // 2x 屏上左栏 400 逻辑 px；拖到 1x 屏，物理 800 → 逻辑 800
  assert.equal(convertLeftPixels(400, 2, 1), 800);
  // 反向
  assert.equal(convertLeftPixels(800, 1, 2), 400);
});

test('比例存法跨屏天然无需换算', () => {
  const before = resolveSaved({ ratio: 0.4 }, 1000, { currentScale: 2 });
  const after = resolveSaved({ ratio: 0.4 }, 1000, { currentScale: 1 });
  assert.equal(before.left, after.left);
  assert.equal(before.source, 'ratio');
});

test('像素反例：不处理缩放，换屏后整个布局错位', () => {
  const unconverted = layoutFromPixelsForTest(1000, 400); // 忽略 savedScale
  const converted = resolveSaved({ left: 400, scale: 2 }, 1000, { currentScale: 1 });
  assert.equal(unconverted.left, 400); // 错：本应 800
  assert.equal(converted.convertedLeft, 800);
  assert.equal(converted.source, 'pixel');
});

test('旧像素记录会被换算成比例并受上下限约束', () => {
  const r = resolveSaved({ left: 1600, scale: 2 }, 1000, { currentScale: 2, minRight: 200 });
  // 换算后 1600 → 映射到 1000 宽上超上限，夹到 max
  assert.ok(r.ratio <= 0.8 + 1e-9);
  assert.equal(r.source, 'pixel');
});

// ── 精确还原 vs 缩放友好 ─────────────────────────────────────────────────

test('比例存：缩放友好，但同一比例在不同窗口宽度下落点不同', () => {
  const l1 = layout(1000, 0.3);
  const l2 = layout(1200, 0.3);
  assert.notEqual(l1.left, l2.left);
  assert.equal(l1.ratio, l2.ratio);
});

test('精确模式额外存像素与缩放比，同屏同缩放下逐像素还原', () => {
  const saved = saveLayout(layout(1200, 0.3), { exact: true, scale: 2 });
  assert.equal(saved.ratio, 0.3);
  assert.equal(saved.left, 360);
  assert.equal(saved.scale, 2);
  // 默认路径优先比例
  assert.equal(resolveSaved(saved, 1200, { currentScale: 2 }).left, 360);
  assert.equal(resolveSaved(saved, 1200, { currentScale: 2 }).source, 'ratio');
  // 显式走精确像素路径：同一屏同一缩放，逐像素一致
  const exact = resolveSaved(saved, 1200, { currentScale: 2, preferPixel: true });
  assert.equal(exact.left, 360);
  assert.equal(exact.source, 'pixel');
  // 换到 1x 屏时像素路径按缩放比换算（360@2x 物理 720 → 1x 逻辑 720）
  assert.equal(resolveSaved(saved, 1200, { currentScale: 1, preferPixel: true }).convertedLeft, 720);
});

test('两次布局重放：同一串缩放与拖拽给出同样的布局', () => {
  const steps = [
    { total: 1200, ratio: 0.4 },
    { total: 900, ratio: 0.4 },
    { total: 220, ratio: 0.4 },
    { total: 1000, ratio: 0.05 },
    { total: 1000, ratio: 0.95 },
  ];
  const a = replayLayout(steps);
  const b = replayLayout(steps);
  assert.deepEqual(a, b);
  // 快照键与布局内容一一对应，不含时间/随机
  assert.deepEqual(a.map(layoutSnapshot), b.map(layoutSnapshot));
  assert.deepEqual(a.map((l) => snapshotKey(l.total, l.ratio)), a.map((l) => snapshotKey(l.total, l.ratio)));
});

// ── 对照：比例+上下限 vs 布局预设 ────────────────────────────────────────

test('布局预设：简单但不允许自由拖动', () => {
  // 预设 = 固定比例集合，只能在这几个档位之间切换
  assert.deepEqual(PRESETS, [0.25, 0.5, 0.75]);
  const pick = PRESETS[1];
  assert.equal(layout(1000, pick).left, 500);
});

test('图标档位：下限取最大档 32，16/24/32 都能放下', () => {
  assert.deepEqual(ICON_SIZE_TIERS, [16, 24, 32]);
  assert.ok(DEFAULT_ICON_WIDTH >= Math.max(...ICON_SIZE_TIERS));
  assert.ok(DEFAULT_ICON_WIDTH < 2 * Math.max(...ICON_SIZE_TIERS)); // 不浪费到两倍
});

test('断点值对照：三档图标 × 不同右栏最小宽度', () => {
  const rows = ICON_SIZE_TIERS.map((w) => ({ icon: w, breakpoint: w + DEFAULT_MIN_RIGHT }));
  assert.deepEqual(rows, [
    { icon: 16, breakpoint: 216 },
    { icon: 24, breakpoint: 224 },
    { icon: 32, breakpoint: 232 },
  ]);
});
