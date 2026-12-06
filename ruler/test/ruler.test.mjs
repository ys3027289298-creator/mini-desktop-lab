
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert, ticks, snap, measure, resolveUnit, pxPerMm, rulerDensity, tickStep, unitLabel } from '../src/ruler.mjs';

test('像素转毫米', () => {
  assert.ok(Math.abs(convert(96, 96).value - 25.4) < 0.01);
});
test('像素转英寸', () => {
  assert.equal(convert(96, 96, { unit: 'in' }).value, 1);
});
test('像素转点', () => {
  assert.equal(convert(96, 96, { unit: 'pt' }).value, 72);
});
test('非法 dpi 返回零', () => {
  assert.equal(convert(96, 0).reason, 'bad_dpi');
});
test('未知单位原样返回像素', () => {
  assert.equal(convert(96, 96, { unit: 'x' }).value, 96);
});
test('放大时刻度变密', () => {
  assert.ok(ticks(2).gapPx >= 40);
});
test('缩小时间隔加倍', () => {
  assert.ok(ticks(0.1).step > ticks(1).step);
});
test('刻度间距不小于阈值', () => {
  assert.ok(ticks(0.05).gapPx >= 40);
});
test('靠近整刻度吸附', () => {
  assert.equal(snap(9.9, 10).snapped, true);
});
test('吸附到最近刻度', () => {
  assert.equal(snap(9.9, 10).value, 10);
});
test('远离刻度不吸附', () => {
  assert.equal(snap(15, 10).snapped, false);
});
test('水平垂直距离', () => {
  const r = measure({ x: 0, y: 0 }, { x: 3, y: 4 });
  assert.deepEqual([r.dx, r.dy, r.length], [3, 4, 5]);
});

test('图纸单位优先读元数据', () => {
  assert.equal(resolveUnit({ metadata: { unit: 'in' } }, 'mm'), 'in');
});
test('元数据缺失时用用户默认单位', () => {
  assert.equal(resolveUnit({}, 'mm'), 'mm');
});
test('元数据单位非法时回退默认值', () => {
  assert.equal(resolveUnit({ metadata: { unit: 'furlong' } }, 'in'), 'in');
});
test('用户默认值改毫米外的英寸也成立', () => {
  assert.equal(resolveUnit(undefined, 'in'), 'in');
});

test('物理 DPI 换算每毫米像素数', () => {
  // 80 DPI 校准后：10mm 恰好 10 * 80/25.4 像素
  assert.ok(Math.abs(pxPerMm(80) * 10 - 800 / 25.4) < 1e-9);
});
test('非法 DPI 密度为零而不是 NaN', () => {
  assert.equal(pxPerMm(0), 0);
});

test('标尺密度随画布缩放翻倍', () => {
  assert.equal(rulerDensity(4, 2, 1), 8);
});
test('界面缩放不影响标尺物理比例', () => {
  assert.equal(rulerDensity(4, 2, 1), rulerDensity(4, 2, 1.5));
});
test('画布缩放非法时密度为零', () => {
  assert.equal(rulerDensity(4, 0, 1), 0);
});

test('正常缩放下 1-2-5 序列取到整十间隔', () => {
  // 每单位 4 像素：5 单位 = 20px 不够，10 单位 = 40px 达标
  assert.equal(tickStep(4, { minGapPx: 40 }), 10);
});
test('放大时回到更细的 1-2-5 档', () => {
  // 每单位 10 像素：5 单位 = 50px 已达标
  assert.equal(tickStep(10, { minGapPx: 40 }), 5);
});
test('缩得很小时间隔自动放大', () => {
  const step = tickStep(0.004, { minGapPx: 40 });
  assert.ok(step * 0.004 >= 40);
  assert.ok(step >= 10000);
});
test('任何间隔都不小于最小可辨距离', () => {
  for (const d of [0.01, 0.1, 1, 10, 100]) {
    const step = tickStep(d, { minGapPx: 40 });
    assert.ok(step * d >= 40);
  }
});
test('非法密度间隔为零', () => {
  assert.equal(tickStep(0), 0);
});

test('单位一致时直接标注', () => {
  assert.equal(unitLabel({ metadata: { unit: 'mm' } }, 'mm'), 'mm');
});
test('图纸单位与默认单位混用时明确标出', () => {
  assert.equal(unitLabel({ metadata: { unit: 'in' } }, 'mm'), 'in（图纸单位，默认 mm）');
});
test('无元数据按默认单位标注不告警', () => {
  assert.equal(unitLabel({}, 'in'), 'in');
});
