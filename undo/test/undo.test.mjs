
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStack, mergeable } from '../src/undo.mjs';

test('入栈增加深度', () => {
  const s = createStack();
  s.push({});
  assert.equal(s.depth, 1);
});
test('撤销返回动作', () => {
  const s = createStack();
  s.push({ id: 1 });
  assert.equal(s.undo().action.id, 1);
});
test('空栈撤销失败', () => {
  assert.equal(createStack().undo().reason, 'empty');
});
test('撤销后可重做', () => {
  const s = createStack();
  s.push({ id: 1 });
  s.undo();
  assert.equal(s.redo().action.id, 1);
});
test('新操作清空重做', () => {
  const s = createStack();
  s.push({ id: 1 });
  s.undo();
  s.push({ id: 2 });
  assert.equal(s.redoable, 0);
});
test('超过上限丢弃最旧', () => {
  const s = createStack({ limit: 2 });
  s.push({ id: 1 }); s.push({ id: 2 }); s.push({ id: 3 });
  assert.equal(s.depth, 2);
});
test('清空重置', () => {
  const s = createStack();
  s.push({});
  s.clear();
  assert.equal(s.depth, 0);
});
test('同类型同目标可合并', () => {
  assert.equal(mergeable({ type: 't', target: 'x', at: 0 }, { type: 't', target: 'x', at: 100 }), true);
});
test('超过时间窗口不合并', () => {
  assert.equal(mergeable({ type: 't', target: 'x', at: 0 }, { type: 't', target: 'x', at: 9999 }), false);
});
test('目标不同不合并', () => {
  assert.equal(mergeable({ type: 't', target: 'x', at: 0 }, { type: 't', target: 'y', at: 10 }), false);
});
