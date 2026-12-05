
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMenu, toggleChecked, applyEnabled, findConflicts } from '../src/menu.mjs';

test('构建基本菜单项', () => {
  const m = buildMenu([{ id: 'save', label: 'Save' }]);
  assert.equal(m[0].label, 'Save');
});
test('分隔符保留', () => {
  assert.equal(buildMenu([{ type: 'separator' }])[0].type, 'separator');
});
test('mac 上 Ctrl 变 Cmd', () => {
  const m = buildMenu([{ id: 's', label: 'S', accel: 'Ctrl+S' }], { platform: 'darwin' });
  assert.equal(m[0].accel, 'Cmd+S');
});
test('windows 上保持 Ctrl', () => {
  const m = buildMenu([{ id: 's', label: 'S', accel: 'Ctrl+S' }], { platform: 'win32' });
  assert.equal(m[0].accel, 'Ctrl+S');
});
test('嵌套子菜单', () => {
  const m = buildMenu([{ id: 'file', label: 'File', submenu: [{ id: 'new', label: 'New' }] }]);
  assert.equal(m[0].submenu[0].id, 'new');
});

test('点击切换勾选', () => {
  const m = toggleChecked([{ id: 'a', checked: false }], 'a');
  assert.equal(m[0].checked, true);
});
test('单选组互斥', () => {
  const menu = [{ id: 'a', group: 'g', checked: true }, { id: 'b', group: 'g', checked: false }];
  const m = toggleChecked(menu, 'b', { group: 'g' });
  assert.equal(m.find((x) => x.id === 'a').checked, false);
  assert.equal(m.find((x) => x.id === 'b').checked, true);
});

test('按条件禁用', () => {
  const m = applyEnabled([{ id: 'save' }], (id) => id !== 'save');
  assert.equal(m[0].enabled, false);
});
test('子菜单也应用禁用', () => {
  const m = applyEnabled([{ id: 'f', submenu: [{ id: 'x' }] }], () => false);
  assert.equal(m[0].submenu[0].enabled, false);
});

test('检测快捷键冲突', () => {
  const c = findConflicts([{ id: 'a', accel: 'Ctrl+S' }, { id: 'b', accel: 'Ctrl+S' }]);
  assert.equal(c.length, 1);
});
test('无冲突返回空', () => {
  assert.deepEqual(findConflicts([{ id: 'a', accel: 'Ctrl+S' }]), []);
});
