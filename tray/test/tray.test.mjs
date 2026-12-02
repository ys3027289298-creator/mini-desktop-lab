
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMenu } from '../src/tray.mjs';

const items = [
  { id: 'show', label: '显示', type: 'normal' },
  { id: 'auto', label: '自动启动', type: 'checkbox', checked: false },
  { id: 'sep1', type: 'separator' },
  { id: 'quit', label: '退出', type: 'normal' },
];

test('勾选项初始状态', () => {
  assert.equal(createMenu(items).isChecked('auto'), false);
});
test('切换勾选', () => {
  const m = createMenu(items);
  assert.equal(m.toggle('auto'), true);
  assert.equal(m.isChecked('auto'), true);
});
test('非勾选项切换返回 null', () => {
  assert.equal(createMenu(items).toggle('show'), null);
});
test('派发普通项', () => {
  assert.equal(createMenu(items).dispatch('show').ok, true);
});
test('派发不存在项', () => {
  assert.equal(createMenu(items).dispatch('nope').reason, 'not_found');
});
test('禁用项不派发', () => {
  const m = createMenu([{ id: 'x', type: 'normal', enabled: false }]);
  assert.equal(m.dispatch('x').reason, 'disabled');
});
test('隐藏项不出现在可见列表', () => {
  const m = createMenu([{ id: 'a', type: 'normal' }, { id: 'b', type: 'normal', visible: false }]);
  assert.deepEqual(m.visible().map((x) => x.id), ['a']);
});
test('分隔符被过滤', () => {
  assert.deepEqual(createMenu(items).visible().map((x) => x.id), ['show', 'auto', 'quit']);
});
test('派发勾选项返回新状态', () => {
  assert.equal(createMenu(items).dispatch('auto').checked, true);
});
