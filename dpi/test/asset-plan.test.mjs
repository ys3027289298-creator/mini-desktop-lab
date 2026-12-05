
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bitmapBytes, vectorBytes, pickDensity, densityCoverage, iconSetBytes,
  retention, chooseRepresentation, buildAssetPlan,
  BITMAP_DENSITIES, COMMON_SCALES, EXTENDED_SCALES, DEFAULT_ICONS,
  DEFAULT_BUDGET_BYTES, COMPLEXITY_LIMIT,
} from '../src/asset-plan.mjs';

test('2 倍图覆盖 1x～2x 全部常用档位且零放大', () => {
  const c = densityCoverage();
  assert.deepEqual(c.upscaledScales, []);
  assert.equal(c.upscaleRate, 0);
  assert.equal(c.maxBlur, 0);
});

test('1.25 倍屏选用 2x 图向下采样', () => {
  const r = pickDensity(1.25);
  assert.equal(r.density, 2);
  assert.equal(r.upscaled, false);
  assert.ok(r.ratio < 1);
});

test('2 倍屏 2x 图一比一', () => {
  const r = pickDensity(2);
  assert.equal(r.density, 2);
  assert.equal(r.ratio, 1);
});

test('只有 1x 图时 2 倍屏被迫放大并记满模糊', () => {
  const r = pickDensity(2, [1]);
  assert.equal(r.upscaled, true);
  assert.equal(r.blur, 1);
});

test('超过最高密度档才放大', () => {
  const c = densityCoverage(BITMAP_DENSITIES, EXTENDED_SCALES);
  assert.ok(c.upscaleRate > 0);
  assert.equal(pickDensity(2.5).density, 2);
  assert.equal(pickDensity(2.5).upscaled, true);
});

test('位图字节随面积增长且单调', () => {
  const a = bitmapBytes(16);
  const b = bitmapBytes(32);
  const c = bitmapBytes(48);
  assert.ok(a < b && b < c);
});

test('矢量字节随复杂度线性增长', () => {
  assert.ok(vectorBytes(20) < vectorBytes(60));
  assert.equal(vectorBytes(60) - vectorBytes(40), vectorBytes(40) - vectorBytes(20));
});

test('简单图标细节保留率封顶为 1', () => {
  assert.equal(retention(10), 1);
  assert.equal(retention(0), 1);
});

test('复杂图标在最小尺寸下细节丢失', () => {
  assert.ok(retention(520) < 0.1);
});

test('复杂度分界线两侧的代表方式相反', () => {
  const simple = chooseRepresentation({ id: 'a', complexity: COMPLEXITY_LIMIT - 1 });
  const complex = chooseRepresentation({ id: 'b', complexity: COMPLEXITY_LIMIT + 1 });
  assert.equal(simple.representation, 'vector');
  assert.equal(complex.representation, 'bitmap');
});

test('分界线上取矢量（保留率刚达标）', () => {
  const edge = chooseRepresentation({ id: 'e', complexity: COMPLEXITY_LIMIT });
  assert.equal(edge.representation, 'vector');
  assert.ok(edge.detailRetention >= 0.4);
});

test('默认八状态图标中六个走矢量、两个走位图', () => {
  const plan = buildAssetPlan(DEFAULT_ICONS);
  assert.equal(plan.decisions.filter((d) => d.representation === 'vector').length, 6);
  assert.equal(plan.decisions.filter((d) => d.representation === 'bitmap').length, 2);
});

test('混合方案比全位图省八成以上', () => {
  const plan = buildAssetPlan(DEFAULT_ICONS);
  assert.ok(plan.savingsVsBitmapOnly > 0.8);
});

test('混合方案体积在预算两成以内', () => {
  const plan = buildAssetPlan(DEFAULT_ICONS, { budgetBytes: DEFAULT_BUDGET_BYTES });
  assert.equal(plan.withinBudget, true);
  assert.ok(plan.budgetError <= 0.2);
});

test('全矢量更小，但复杂图标会走样（只作对照）', () => {
  const plan = buildAssetPlan(DEFAULT_ICONS);
  assert.ok(plan.bytes.vectorOnly < plan.bytes.hybrid);
  assert.ok(plan.bytes.hybrid < plan.bytes.bitmapOnly);
});

test('同一份图标清单重算两次逐字段相同', () => {
  const a = buildAssetPlan(DEFAULT_ICONS);
  const b = buildAssetPlan(DEFAULT_ICONS);
  assert.deepEqual(a, b);
  assert.equal(a.deterministicKey, b.deterministicKey);
});

test('图标清单顺序反转不影响总体积', () => {
  const a = buildAssetPlan(DEFAULT_ICONS);
  const b = buildAssetPlan([...DEFAULT_ICONS].reverse());
  assert.equal(a.bytes.hybrid, b.bytes.hybrid);
});

test('常用档位到 200% 为止', () => {
  assert.equal(Math.max(...COMMON_SCALES), 2);
});
