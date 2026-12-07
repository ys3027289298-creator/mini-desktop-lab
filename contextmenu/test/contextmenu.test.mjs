
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { place, items, move, close } from '../src/contextmenu.mjs';

test('菜单在视口内不动', () => {
  const r = place(10, 10, { width: 100, height: 100 }, { width: 800, height: 600 });
  assert.equal(r.left, 10);
});
test('超出右侧往左靠', () => {
  const r = place(780, 10, { width: 100, height: 100 }, { width: 800, height: 600 });
  assert.equal(r.left, 700);
});
test('超出底部往上靠', () => {
  const r = place(10, 580, { width: 100, height: 100 }, { width: 800, height: 600 });
  assert.equal(r.top, 500);
});
test('翻转标记', () => {
  assert.equal(place(780, 10, { width: 100, height: 100 }, { width: 800, height: 600 }).flippedX, true);
});
test('禁用项不可点', () => {
  assert.equal(items([{ disabled: true }])[0].clickable, false);
});
test('隐藏项不可点', () => {
  assert.equal(items([{ hidden: true }])[0].clickable, false);
});
test('正常项可点', () => {
  assert.equal(items([{}])[0].clickable, true);
});
test('向下跳过禁用', () => {
  const list = [{ clickable: true }, { clickable: false }, { clickable: true }];
  assert.equal(move(list, 0, 1).index, 2);
});
test('到底回到头', () => {
  const list = [{ clickable: true }, { clickable: true }];
  assert.equal(move(list, 1, 1).index, 0);
});
test('全禁用回到负一', () => {
  assert.equal(move([{ clickable: false }], 0, 1).index, -1);
});
test('点外部关闭', () => {
  assert.equal(close('outside').closed, true);
});
test('点内部不关', () => {
  assert.equal(close('inside').closed, false);
});
