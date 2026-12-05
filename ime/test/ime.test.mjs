
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state, isComposingEvent, enterAction, candidatePos, effectiveLength, ENTER_GRACE_MS } from '../src/ime.mjs';

test('开始组合', () => {
  assert.equal(state({ type: 'compositionstart' }).composing, true);
});
test('结束组合要提交', () => {
  assert.equal(state({ type: 'compositionend' }).shouldCommit, true);
});
test('其他事件不改变状态', () => {
  assert.equal(state({ type: 'input' }).composing, null);
});
test('isComposing 为真算组合中', () => {
  assert.equal(isComposingEvent({ isComposing: true }), true);
});
test('keyCode 229 兜底算组合中', () => {
  assert.equal(isComposingEvent({ keyCode: 229 }), true);
});
test('普通按键不算组合中', () => {
  assert.equal(isComposingEvent({ isComposing: false, keyCode: 13 }), false);
});
test('组合中回车被忽略', () => {
  assert.equal(enterAction(true).action, 'ignore');
});
test('组合刚结束的时间窗内回车仍被忽略', () => {
  assert.deepEqual(enterAction(false, { sinceCompositionEnd: 30 }), { action: 'ignore', reason: 'grace' });
});
test('时间窗边界上不再忽略', () => {
  assert.equal(enterAction(false, { sinceCompositionEnd: ENTER_GRACE_MS }).action, 'submit');
});
test('时间窗过后回车提交', () => {
  assert.equal(enterAction(false, { sinceCompositionEnd: 500 }).action, 'submit');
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
test('长度校验只算已上屏文字', () => {
  assert.equal(effectiveLength('ab', 'zhongwen'), 2);
});
test('无组合时按原值', () => {
  assert.equal(effectiveLength('abc', ''), 3);
});
test('展示总长时才计入组合中文字', () => {
  assert.equal(effectiveLength('ab', '中文', { countComposing: true }), 4);
});
