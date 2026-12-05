
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { columns, positionAt, collides, resolve, clamp } from '../src/grid.mjs';

test('宽屏多列', () => {
  assert.ok(columns(1200) >= 4);
});
test('窄屏至少一列', () => {
  assert.equal(columns(100), 1);
});
test('列数随宽度单调', () => {
  assert.ok(columns(1600) >= columns(800));
});
test('超小最小宽度不至于零列', () => {
  assert.equal(columns(100, { minWidth: 0 }), 1);
});
test('首项在原点', () => {
  assert.deepEqual([positionAt(0, 3).x, positionAt(0, 3).y], [0, 0]);
});
test('第二项换列', () => {
  assert.equal(positionAt(1, 3).col, 1);
});
test('整行后换行', () => {
  assert.equal(positionAt(3, 3).row, 1);
});
test('同行不碰撞', () => {
  assert.equal(collides({ col: 0, row: 0, span: 1 }, { col: 1, row: 0, span: 1 }), false);
});
test('同位置碰撞', () => {
  assert.equal(collides({ col: 0, row: 0, span: 1 }, { col: 0, row: 0, span: 1 }), true);
});
test('跨列重叠碰撞', () => {
  assert.equal(collides({ col: 0, row: 0, span: 2 }, { col: 1, row: 0, span: 1 }), true);
});
test('重排把冲突项下推', () => {
  const r = resolve([{ id: 1, col: 0, row: 0, span: 1 }, { id: 2, col: 0, row: 0, span: 1 }]);
  assert.equal(r[1].row, 1);
});
test('不冲突的保持原位', () => {
  const r = resolve([{ id: 1, col: 0, row: 0, span: 1 }, { id: 2, col: 1, row: 0, span: 1 }]);
  assert.equal(r[1].row, 0);
});
test('超出列数的夹回', () => {
  assert.equal(clamp({ col: 9, span: 1 }, 3).col, 2);
});
test('跨列数超过总列数时收缩', () => {
  assert.equal(clamp({ col: 0, span: 5 }, 3).span, 3);
});
