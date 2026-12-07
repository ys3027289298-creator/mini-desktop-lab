
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composing, commit, page, switchMode } from '../src/inputmethod.mjs';

test('组合中光标合法', () => {
  assert.equal(composing('abc', 2).cursor, 2);
});
test('光标越界被夹住', () => {
  assert.equal(composing('abc', 99).cursor, 3);
});
test('空串不在组合态', () => {
  assert.equal(composing('', 0).inComposition, false);
});
test('上屏插入到光标处', () => {
  assert.equal(commit('ab', 'X', 1).value, 'aXb');
});
test('上屏后光标后移', () => {
  assert.equal(commit('ab', 'X', 1).cursor, 2);
});
test('上屏清空组合串', () => {
  assert.equal(commit('ab', 'X', 1).cleared, true);
});
test('候选首页', () => {
  assert.equal(page([1, 2, 3, 4, 5, 6]).items.length, 5);
});
test('第一页没有上一页', () => {
  assert.equal(page([1, 2]).hasPrev, false);
});
test('还有下一页', () => {
  assert.equal(page([1, 2, 3, 4, 5, 6]).hasNext, true);
});
test('切换保留组合串', () => {
  assert.equal(switchMode({ composing: 'ni' }, 'en').kept, true);
});
test('切换更新模式', () => {
  assert.equal(switchMode({}, 'en').mode, 'en');
});
