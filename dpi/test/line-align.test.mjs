
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toPhysical, toLogical, targetPhysicalWidth, alignLineWidth, alignLineDetail,
  lineWidthError, compareStrategies, roundingBench, COMMON_WIDTHS, COMMON_SCALES,
} from '../src/line-align.mjs';

test('1.5 倍屏上 1 逻辑像素对齐到 2 物理像素', () => {
  assert.equal(targetPhysicalWidth(1, 1.5), 2);
  assert.equal(alignLineWidth(1, 1.5), 2 / 1.5);
});

test('1 倍屏线宽不变', () => {
  assert.equal(alignLineWidth(1, 1), 1);
  assert.equal(alignLineWidth(2, 1), 2);
});

test('2 倍屏 1 逻辑像素正好 2 物理像素', () => {
  assert.equal(alignLineWidth(1, 2), 1);
});

test('线宽至少一个物理像素，不能 floor 成 0', () => {
  assert.equal(targetPhysicalWidth(0.4, 1), 1);
  assert.equal(targetPhysicalWidth(0, 2), 1);
});

test('对齐后的逻辑线宽换回物理是整数', () => {
  for (const s of COMMON_SCALES) {
    for (const w of COMMON_WIDTHS) {
      const aligned = alignLineWidth(w, s);
      const px = aligned * s;
      assert.ok(Math.abs(px - Math.round(px)) < 1e-9, `${w}@${s} -> ${aligned} (${px}px)`);
      assert.ok(px >= 1);
    }
  }
});

test('绘制起点吸附到整物理像素后是 crisp', () => {
  const r = alignLineDetail(1, 1.5, { offset: 10 });
  assert.equal(r.crisp, true);
  assert.equal(r.startPhysical, 15);
});

test('起点落在半物理像素时标记 not crisp', () => {
  const r = alignLineDetail(1, 2, { offset: 0.25 });
  assert.equal(r.crisp, false);
});

test('1.5 倍屏 1 像素线相对误差', () => {
  // 目标 1.5 → 取 2，误差 0.5/1.5 = 0.3333
  assert.ok(Math.abs(lineWidthError(1, 1.5) - 1 / 3) < 1e-9);
});

test('round 的误差小于 floor 与 ceil', () => {
  const r = compareStrategies(COMMON_WIDTHS, COMMON_SCALES);
  assert.ok(r.round.maxError < r.floor.maxError);
  assert.ok(r.round.maxError < r.ceil.maxError);
  assert.ok(r.round.meanError < r.floor.meanError);
});

test('不对齐时有非整数物理像素', () => {
  const r = compareStrategies(COMMON_WIDTHS, COMMON_SCALES);
  assert.ok(r.raw.fractionalRate > 0.5);
  assert.equal(r.round.fractionalRate, 0);
  assert.equal(r.floor.fractionalRate, 0);
});

test('基准输出是确定性的', () => {
  const a = roundingBench();
  const b = roundingBench();
  assert.deepEqual(a, b);
});

test('非法比例时原样返回整数', () => {
  assert.equal(toPhysical(10, 0), 10);
  assert.equal(toLogical(10, 0), 10);
});
