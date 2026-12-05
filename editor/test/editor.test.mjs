
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, canCoalesceEdit, isBoundaryChar, adjustCursor, createAutosave } from '../src/editor.mjs';

test('压入后可撤销', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  assert.equal(h.canUndo, true);
});
test('撤销回到上一状态', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  assert.equal(h.undo().content, 'a');
});
test('重做回到下一状态', () => {
  const h = createHistory();
  h.push('a'); h.push('b');
  h.undo();
  assert.equal(h.redo().content, 'b');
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
  assert.equal(h.current.content, 'd');
});
test('历史项带光标区间，撤销时光标跟着回到快照位置', () => {
  const h = createHistory();
  h.push({ content: '', cursor: { start: 0, end: 0 } });
  h.push({ content: 'abc', cursor: { start: 3, end: 3 } });
  const back = h.undo();
  assert.deepEqual(back.cursor, { start: 0, end: 0 });
  const forward = h.redo();
  assert.deepEqual(forward.cursor, { start: 3, end: 3 });
});
test('裸字符串压入时光标默认在文档末尾', () => {
  const h = createHistory();
  h.push('abc');
  assert.deepEqual(h.current.cursor, { start: 3, end: 3 });
});
test('光标越界会被夹回文档范围', () => {
  const h = createHistory();
  h.push({ content: 'ab', cursor: { start: -5, end: 99 } });
  assert.deepEqual(h.current.cursor, { start: 0, end: 2 });
});
test('连续字符输入合并为一个撤销步', () => {
  const h = createHistory();
  h.push({ content: '', cursor: 0 });
  let doc = '';
  for (const ch of 'hello') {
    doc += ch;
    const r = h.record({ content: doc, cursor: doc.length }, { at: doc.length - 1, inserted: ch });
    assert.equal(r.merged, ch !== 'h');
  }
  assert.equal(h.size, 2);
  const back = h.undo();
  assert.equal(back.content, '');
  assert.deepEqual(back.cursor, { start: 0, end: 0 });
});
test('遇到空格断开撤销步，一次撤销只回一个词', () => {
  const h = createHistory();
  h.push({ content: '', cursor: 0 });
  let doc = '';
  for (const ch of 'hello world') {
    doc += ch;
    h.record({ content: doc, cursor: doc.length }, { at: doc.length - 1, inserted: ch });
  }
  // 初始项 + hello + 空格开启的「 world」，共三步；空格归到后词一组
  assert.equal(h.size, 3);
  assert.equal(h.undo().content, 'hello');
  assert.equal(h.undo().content, '');
});
test('遇到标点断开撤销步', () => {
  assert.equal(isBoundaryChar(','), true);
  assert.equal(isBoundaryChar('。'), true);
  assert.equal(isBoundaryChar('a'), false);
  const h = createHistory();
  h.push({ content: '', cursor: 0 });
  let doc = '';
  for (const ch of 'a,b') {
    doc += ch;
    h.record({ content: doc, cursor: doc.length }, { at: doc.length - 1, inserted: ch });
  }
  assert.equal(h.size, 3);
});
test('删除操作各自独立成步，不与输入合并', () => {
  const h = createHistory();
  h.push({ content: 'abc', cursor: 3 });
  h.record({ content: 'ab', cursor: 2 }, { at: 2, removed: 1, inserted: '' });
  h.record({ content: 'a', cursor: 1 }, { at: 1, removed: 1, inserted: '' });
  assert.equal(h.size, 3);
});
test('非相邻插入不合并（中间隔了编辑位置）', () => {
  assert.equal(
    canCoalesceEdit(
      { at: 0, removed: 0, inserted: 'ab' },
      { at: 5, removed: 0, inserted: 'c' },
    ),
    false,
  );
});
test('外部修改后重新加载要清空撤销栈', () => {
  const h = createHistory();
  h.push('a'); h.push('ab'); h.push('abc');
  assert.equal(h.canUndo, true);
  // 文件被别的程序改写，带着新内容重新加载：旧栈作废
  h.reset({ content: 'xyz', cursor: 3 });
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, false);
  assert.equal(h.size, 1);
  assert.equal(h.current.content, 'xyz');
  assert.equal(h.undo(), null);
});
test('无参数重置得到空栈', () => {
  const h = createHistory();
  h.push('a');
  h.reset();
  assert.equal(h.size, 0);
  assert.equal(h.current, null);
});
test('同一串编辑与撤销重放两次，文档和光标完全一致', () => {
  function replay() {
    const h = createHistory();
    h.push({ content: '', cursor: 0 });
    let doc = '';
    for (const ch of 'hello world, foo') {
      doc += ch;
      h.record({ content: doc, cursor: doc.length }, { at: doc.length - 1, inserted: ch });
    }
    h.record({ content: doc.slice(0, -1), cursor: doc.length - 1 }, { at: doc.length - 1, removed: 1, inserted: '' });
    const states = [];
    let s;
    while ((s = h.undo()) !== null) states.push({ content: s.content, cursor: { ...s.cursor } });
    return states;
  }
  assert.deepEqual(replay(), replay());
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
