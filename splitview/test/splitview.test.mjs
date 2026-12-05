
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, snapRatio, restore, multi } from '../src/splitview.mjs';

test('按比例切分', () => {
  const r = split(1000, 0.5);
  assert.deepEqual([r.left, r.right], [500, 500]);
});
test('左栏不小于最小宽度', () => {
  assert.equal(split(1000, 0.1).left, 200);
});
test('右栏不小于最小宽度', () => {
  assert.equal(split(1000, 0.95).right, 200);
});
test('太窄无法切分', () => {
  assert.equal(split(300, 0.5).reason, 'too_narrow');
});
test('接近预设时吸附', () => {
  assert.equal(snapRatio(0.51).snapped, true);
});
test('吸附到最近预设', () => {
  assert.equal(snapRatio(0.51).ratio, 0.5);
});
test('远离预设不吸附', () => {
  assert.equal(snapRatio(0.6).snapped, false);
});
test('保存比例可还原', () => {
  assert.equal(restore({ ratio: 0.3 }, 1000).restored, true);
});
test('无记录用默认', () => {
  assert.equal(restore(null, 1000).ratio, 0.5);
});
test('还原后仍受最小宽度约束', () => {
  assert.equal(restore({ ratio: 0.01 }, 1000).ratio, 0.2);
});
test('多栏均分', () => {
  assert.equal(multi(900, 3).each, 300);
});
test('多栏最后一份吃掉余数', () => {
  const r = multi(1000, 3);
  assert.equal(r.sizes.reduce((a, b) => a + b, 0), 1000);
});
test('多栏太窄被拒', () => {
  assert.equal(multi(500, 5).reason, 'too_narrow');
});
