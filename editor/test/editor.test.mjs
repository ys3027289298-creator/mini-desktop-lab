
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, adjustCursor, createAutosave } from '../src/editor.mjs';

test('压入后可撤销', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  assert.equal(h.canUndo, true);
});
test('撤销回到上一状态', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  assert.equal(h.undo(), 'a');
});
test('重做回到下一状态', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  h.undo();
  assert.equal(h.redo(), 'b');
});
test('初始不能撤销', () => {
  assert.equal(createHistory().canUndo, false);
});
test('撤销后压新状态清空重做', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  h.undo();
  h.push('c');
  assert.equal(h.canRedo, false);
});
test('超过上限丢弃最旧的', () => {
  const h = createHistory({ limit: 3 });
  for (const s of ['a', 'b', 'c', 'd']) h.push(s);
  assert.equal(h.size, 3);
  assert.equal(h.current, 'd');
});
test('在光标之后编辑不影响光标', () => {
  assert.equal(adjustCursor(5, { at: 10, inserted: 3 }), 5);
});
test('在光标之前插入要后移', () => {
  assert.equal(adjustCursor(5, { at: 2, inserted: 3 }), 8);
});
test('删除光标之前的文字要前移', () => {
  assert.equal(adjustCursor(5, { at: 2, removed: 2 }), 3);
});
test('删除包含光标的文字不能为负', () => {
  assert.ok(adjustCursor(1, { at: 0, removed: 5 }) >= 0);
});
test('改动后未到延迟不存', () => {
  let t = 0;
  const a = createAutosave({ now: () => t });
  a.touch();
  t = 100;
  assert.equal(a.tick().saved, false);
});
test('到延迟后保存', () => {
  let t = 0;
  const a = createAutosave({ now: () => t });
  a.touch();
  t = 2000;
  assert.equal(a.tick().saved, true);
});
test('失焦强制保存', () => {
  const a = createAutosave();
  a.touch();
  assert.equal(a.flush().forced, true);
});
test('没有改动不保存', () => {
  assert.equal(createAutosave().tick().saved, false);
});
