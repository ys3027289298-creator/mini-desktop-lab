
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step, readable, remember, recall, reset } from '../src/scale.mjs';

test('往上加一档', () => {
  assert.equal(step(1, 1), 1.25);
});
test('到顶不再加', () => {
  assert.equal(step(2, 1), 2);
});
test('到底不再减', () => {
  assert.equal(step(1, -1), 1);
});
test('未知档位从头算', () => {
  assert.equal(step(1.1, 1), 1.25);
});
test('字号够可读', () => {
  assert.equal(readable(14, 1).ok, true);
});
test('缩小后不可读', () => {
  assert.equal(readable(14, 0.5).ok, false);
});
test('记住本屏比例', () => {
  assert.equal(remember({}, 'a', 1.5).a, 1.5);
});
test('取回本屏比例', () => {
  assert.equal(recall({ a: 1.5 }, 'a'), 1.5);
});
test('没记过用默认', () => {
  assert.equal(recall({}, 'b'), 1);
});
test('重置清掉记录', () => {
  assert.equal(recall(reset({ a: 1.5 }, 'a'), 'a'), 1);
});
