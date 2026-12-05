
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, snapRatio, restore, multi } from '../src/splitview.mjs';

test('按比例切分', () => {
  const r = split(1000, 0.5);
  assert.deepEqual([r.left, r.right], [500, 500]);
});
test('左栏不小于最小宽度（下限由图标宽度定出）', () => {
  // 旧行为把下限写死成 200px；现在下限 = 32px 图标位
  assert.equal(split(1000, 0.01).left, 32);
});
test('右栏不小于最小宽度', () => {
  assert.equal(split(1000, 0.95).right, 200);
});
test('低于两栏最小宽度之和时无法切分', () => {
  // 断点 = 图标 32 + 右栏 200 = 232
  assert.equal(split(200, 0.5).reason, 'too_narrow');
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
test('还原后仍受比例下限约束', () => {
  // 0.01 被夹到 iconWidth/total = 32/1000
  assert.equal(restore({ ratio: 0.01 }, 1000).ratio, 0.032);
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
