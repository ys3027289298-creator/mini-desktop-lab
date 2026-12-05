
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert, ticks, snap, measure } from '../src/ruler.mjs';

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
