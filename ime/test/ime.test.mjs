
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state, enterAction, candidatePos, effectiveLength } from '../src/ime.mjs';

test('开始组合', () => {
  assert.equal(state({ type: 'compositionstart' }).composing, true);
});
test('结束组合要提交', () => {
  assert.equal(state({ type: 'compositionend' }).shouldCommit, true);
});
test('其他事件不改变状态', () => {
  assert.equal(state({ type: 'input' }).composing, null);
});
test('组合中回车被忽略', () => {
  assert.equal(enterAction(true).action, 'ignore');
});
test('非组合中回车提交', () => {
  assert.equal(enterAction(false).action, 'submit');
});
test('关闭回车提交时换行', () => {
  assert.equal(enterAction(false, { submitOnEnter: false }).action, 'newline');
});
test('候选窗在下方', () => {
  assert.equal(candidatePos({ y: 100, height: 20 }, { height: 800 }).above, false);
});
test('靠近底部翻到上方', () => {
  assert.equal(candidatePos({ y: 700, height: 20 }, { height: 800 }).above, true);
});
test('上方位置不为负', () => {
  assert.ok(candidatePos({ y: 10, height: 20 }, { height: 100 }).y >= 0);
});
test('组合中的文字算进长度', () => {
  assert.equal(effectiveLength('ab', '中文'), 4);
});
test('无组合时按原值', () => {
  assert.equal(effectiveLength('abc', ''), 3);
});
