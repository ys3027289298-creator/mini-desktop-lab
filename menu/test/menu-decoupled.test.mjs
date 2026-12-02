
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMenu,
  buildMenuFromBindings,
  applyActionState,
  syncMenuAccelerators,
} from '../src/menu.mjs';
import {
  createBindingTable,
  createActionState,
  createShortcutSystem,
} from '../../shortcut/src/shortcut.mjs';

// ── 平台映射已改为菜单侧调用统一的标准修饰键表 ───────────────────────────────

test('buildMenu 不再用字符串 replace：Control 别名在 darwin 也正确显示 Cmd', () => {
  assert.equal(buildMenu([{ id: 's', label: 'S', accel: 'Control+S' }], { platform: 'darwin' })[0].accel, 'Cmd+S');
  assert.equal(buildMenu([{ id: 's', label: 'S', accel: 'Ctrl+Shift+S' }], { platform: 'darwin' })[0].accel, 'Cmd+Shift+S');
  assert.equal(buildMenu([{ id: 's', label: 'S', accel: 'Cmd+S' }], { platform: 'linux' })[0].accel, 'Ctrl+S');
});

// ── 菜单是快捷键表 + 单一状态源的派生视图 ────────────────────────────────────

const actions = [
  { id: 'save', label: 'Save', accel: 'Ctrl+S', danger: 'safe', scope: 'app' },
  { id: 'undo', label: 'Undo', accel: 'Ctrl+Z', danger: 'safe', scope: 'app' },
  { id: 'delete', label: 'Delete', accel: 'Delete', danger: 'dangerous', scope: 'app' },
];

test('buildMenuFromBindings：显示组合走平台表，启用态走状态源', () => {
  const table = createBindingTable(actions, { platform: 'darwin' });
  const state = createActionState(table.list(), { focused: true });
  state.setEnabled('save', false);
  const menu = buildMenuFromBindings(table, state, { platform: 'darwin' });
  assert.equal(menu[0].id, 'save');
  assert.equal(menu[0].accel, 'Cmd+S');
  assert.equal(menu[0].enabled, false); // 与快捷键判定同源
  assert.equal(menu[1].accel, 'Cmd+Z');
  assert.notEqual(menu[1].enabled, false);
  assert.equal(menu[2].accel, 'Delete');
});

test('buildMenuFromBindings 支持分隔符与直接传记录数组', () => {
  const menu = buildMenuFromBindings(
    [{ id: 'a', label: 'A', accel: 'Ctrl+A' }, { separator: true }, { id: 'b', label: 'B' }],
    null,
    { platform: 'win32' },
  );
  assert.equal(menu[1].type, 'separator');
  assert.equal(menu[0].accel, 'Ctrl+A');
  assert.equal(menu[2].enabled, true); // 无状态源时默认启用
});

test('applyActionState 递归同步子菜单启用态，未知 id 保持原样', () => {
  const table = createBindingTable(actions, { platform: 'linux' });
  const state = createActionState(table.list(), { canDo: (a, ctx) => a.id !== 'delete' || ctx.selection });
  const menu = [
    { id: 'file', label: 'File', submenu: [
      { id: 'save', label: 'Save' },
      { id: 'delete', label: 'Delete' },
      { id: 'mystery', label: 'Mystery' },
    ] },
  ];
  const synced = applyActionState(menu, state);
  assert.equal(synced[0].submenu[0].enabled, true);
  assert.equal(synced[0].submenu[1].enabled, false); // 无选区 → 删除灰
  assert.equal(synced[0].submenu[2].enabled, undefined); // 状态源没有的 id 不动
});

test('syncMenuAccelerators 按 id 用权威表校正旧菜单上的显示组合', () => {
  const table = createBindingTable([{ id: 'save', label: 'Save', accel: 'Ctrl+S' }], { platform: 'darwin' });
  const legacy = [{ id: 'save', label: 'Save', accel: 'Ctrl+S' }]; // 旧内联写法
  const synced = syncMenuAccelerators(legacy, table, { platform: 'darwin' });
  assert.equal(synced[0].accel, 'Cmd+S');
  // 表中没有的菜单项保留原 accel
  const withExtra = [{ id: 'save', accel: 'Ctrl+S' }, { id: 'other', accel: 'Ctrl+O' }];
  const synced2 = syncMenuAccelerators(withExtra, table, { platform: 'darwin' });
  assert.equal(synced2[0].accel, 'Cmd+S');
  assert.equal(synced2[1].accel, 'Ctrl+O');
});

// ── 核心反例：菜单灰着但快捷键能按的矛盾必须不可能 ────────────────────────────

test('同一状态源驱动菜单 enabled 与快捷键触发：禁用时两边一致拒绝', () => {
  let saves = 0;
  const sys = createShortcutSystem({
    platform: 'linux',
    actions: [{ id: 'save', label: 'Save', accel: 'Ctrl+S', scope: 'app', handler: () => { saves += 1; } }],
    canDo: (_a, ctx) => ctx.documentOpen,
  });
  // 菜单视图直接从系统的表与状态派生
  const menu = buildMenuFromBindings(sys.table, sys.state, { platform: 'linux' });
  assert.equal(menu[0].enabled, true);
  assert.equal(sys.trigger('Ctrl+S').fired, true);
  assert.equal(saves, 1);

  // 文档关闭 → 唯一状态源判定禁用
  sys.setDocumentOpen(false);
  const menuAfter = applyActionState(menu, sys.state);
  assert.equal(menuAfter[0].enabled, false); // 菜单灰
  const result = sys.trigger('Ctrl+S');
  assert.equal(result.fired, false);
  assert.equal(result.reason, 'disabled'); // 快捷键同样不响应
  assert.equal(saves, 1); // 处理函数没有被调用
});

test('焦点门与菜单状态互不矛盾：后台时应用内键 not-focused，菜单启用态仍由动作源决定', () => {
  const sys = createShortcutSystem({
    platform: 'linux',
    focused: true,
    actions: [{ id: 'save', accel: 'Ctrl+S', handler: () => {} }],
  });
  const menu = buildMenuFromBindings(sys.table, sys.state);
  assert.equal(menu[0].enabled, true);
  sys.setFocused(false);
  assert.equal(sys.trigger('Ctrl+S').reason, 'not-focused');
  // 菜单视图的 enabled 来自动作可用性（这里仍可用），焦点是分发层的前台门
  const menuStillEnabled = applyActionState(menu, sys.state);
  assert.equal(menuStillEnabled[0].enabled, true);
});
