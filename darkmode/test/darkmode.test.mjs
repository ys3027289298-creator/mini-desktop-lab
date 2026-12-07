
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, contrast, cost } from '../src/darkmode.mjs';

test('手动手动优先', () => {
  assert.equal(resolve('dark', false).mode, 'dark');
});
test('手动来源是手动', () => {
  assert.equal(resolve('light', true).source, 'manual');
});
test('跟随系统深色', () => {
  assert.equal(resolve('auto', true).mode, 'dark');
});
test('跟随系统浅色', () => {
  assert.equal(resolve('auto', false).mode, 'light');
});
test('黑白对比度高', () => {
  assert.ok(contrast('#000000', '#ffffff').ratio > 20);
});
test('黑白合格', () => {
  assert.equal(contrast('#000000', '#ffffff').ok, true);
});
test('浅灰对白不合格', () => {
  assert.equal(contrast('#cccccc', '#ffffff').ok, false);
});
test('黑白对比度约为二十一', () => {
  assert.ok(contrast('#000000', '#ffffff').ratio > 20.9);
});
test('变量少不重', () => {
  assert.equal(cost(100).heavy, false);
});
test('变量多重', () => {
  assert.equal(cost(300).heavy, true);
});
