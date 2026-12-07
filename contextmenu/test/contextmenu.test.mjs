
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  place,
  items,
  move,
  close,
  METRICS,
  isHiddenItem,
  isDisabledItem,
  isNavigableItem,
  layoutRows,
  buildRows,
  indexMap,
  navigableIndexes,
  firstNavigable,
  lastNavigable,
  handleKey,
  normalizeSelection,
  selectionSize,
  formatDeleteLabel,
  deleteLabel,
  isDeleteEntry,
  DEFAULT_ITEMS,
  buildContextMenu,
  buildMenu,
  createContextMenu,
  deleteConfirmSpec,
  auditDeleteConfirm,
  executeDelete,
  createEventGraph,
  createContextMenuGraph,
  clickPlan,
  replay,
  mulberry32,
  evaluateClick,
  compareStrategies,
  simulateStrategy,
  STRATEGIES,
} from '../src/contextmenu.mjs';

// ---- 基线自检（仓库原有 11 个用例，行为保持不变） ----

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
test('Esc / 滚动 / 失焦都关', () => {
  for (const reason of ['esc', 'scroll', 'blur']) assert.equal(close(reason).closed, true);
});

// ---- 1. 定位夹取：叙事里的右下角场景与边界 ----

test('事故场景：1920×1080 视口右下角右键，菜单被夹回视口内并双向翻转', () => {
  const size = { width: 224, height: 372 };
  const r = place(1872, 1000, size, { width: 1920, height: 1080 });
  assert.equal(r.left, 1920 - 224); // 1696
  assert.equal(r.top, 1080 - 372); // 708
  assert.equal(r.left + size.width <= 1920, true);
  assert.equal(r.top + size.height <= 1080, true);
  assert.equal(r.flippedX, true);
  assert.equal(r.flippedY, true);
});
test('夹出来的位置恰好等于鼠标位置时不算翻转', () => {
  const r = place(700, 500, { width: 100, height: 100 }, { width: 800, height: 600 });
  assert.equal(r.left, 700);
  assert.equal(r.top, 500);
  assert.equal(r.flippedX, false);
  assert.equal(r.flippedY, false);
});
test('菜单比视口还宽时夹到 0，不产生负坐标', () => {
  const r = place(500, 10, { width: 1000, height: 100 }, { width: 800, height: 600 });
  assert.equal(r.left, 0);
  assert.equal(r.top, 10);
  assert.equal(r.flippedX, true);
});
test('夹取算法对任意弹出层成立：小视口 + 任意鼠标坐标', () => {
  const view = { width: 320, height: 240 };
  const size = { width: 180, height: 200 };
  for (const x of [0, 100, 319]) {
    for (const y of [0, 120, 239]) {
      const r = place(x, y, size, view);
      assert.ok(r.left >= 0 && r.left + size.width <= view.width);
      assert.ok(r.top >= 0 && r.top + size.height <= view.height);
      assert.equal(r.flippedX, r.left < x);
      assert.equal(r.flippedY, r.top < y);
    }
  }
});

// ---- 2. 项状态：禁用置灰保位，只有 hidden 移除 ----

// 复现叙事的错位配置：删除是稳定布局的第五行（原始下标 4），
// 它上面有两个禁用项。旧做法把禁用项隐藏后，视觉第五行落到原始第七项。
const STORY_LIST = [
  { id: 'open', label: '打开' }, // 0 第 1 行
  { id: 'open-new', label: '在新窗口打开', disabled: true }, // 1 第 2 行（禁用）
  { id: 'preview', label: '快速预览', disabled: true }, // 2 第 3 行（禁用）
  { id: 'download', label: '下载' }, // 3 第 4 行
  { id: 'delete', label: '删除', danger: true, countAware: true }, // 4 第 5 行 ★记忆
  { id: 'rename', label: '重命名' }, // 5 第 6 行
  { id: 'purge', label: '彻底删除', danger: true }, // 6 第 7 行 ← 旧布局第五行命中
  { id: 'compress', label: '压缩' }, // 7 第 8 行
];

test('谓词：hidden / disabled / clickable 三种标记都认', () => {
  assert.equal(isHiddenItem({ hidden: true }), true);
  assert.equal(isHiddenItem({}), false);
  assert.equal(isDisabledItem({ disabled: true }), true);
  assert.equal(isDisabledItem({ enabled: false }), true);
  assert.equal(isDisabledItem({ clickable: false }), true);
  assert.equal(isNavigableItem({ disabled: true }), false);
  assert.equal(isNavigableItem({ hidden: true }), false);
  assert.equal(isNavigableItem({}), true);
});
test('items() 装饰不删项：禁用项仍在数组原位置', () => {
  const decorated = items(STORY_LIST);
  assert.equal(decorated.length, STORY_LIST.length);
  assert.equal(decorated[1].clickable, false);
  assert.equal(decorated[2].clickable, false);
  assert.equal(decorated[4].clickable, true);
  assert.equal(decorated[4].label, '删除');
});
test('正确布局 gray：两个禁用项保留行位并置灰，第五行仍是删除', () => {
  const rows = buildRows(STORY_LIST);
  assert.equal(rows.length, 8); // 没有 hidden，一行不少
  assert.equal(rows[1].grayed, true);
  assert.equal(rows[2].grayed, true);
  assert.equal(rows[4].originalIndex, 4);
  assert.equal(rows[4].id, 'delete');
  assert.equal(rows[4].clickable, true);
  assert.equal(rows[1].clickable, false);
});
test('旧布局 hide-disabled：禁用项被删，行号与原始下标出现偏移', () => {
  const rows = layoutRows(STORY_LIST, 'hide-disabled');
  assert.deepEqual(rows.map((r) => r.originalIndex), [0, 3, 4, 5, 6, 7]);
  // 视觉第五行（rowIndex 4）= 原始列表第七项（下标 6，彻底删除）
  assert.equal(rows[4].rowIndex, 4);
  assert.equal(rows[4].originalIndex, 6);
  assert.equal(rows[4].id, 'purge');
  assert.equal(rows[4].danger, true);
});
test('indexMap 把偏移量显式算出来', () => {
  const grayMap = indexMap(STORY_LIST, 'gray');
  assert.deepEqual(grayMap.rowToOriginal, [0, 1, 2, 3, 4, 5, 6, 7]);
  const hideMap = indexMap(STORY_LIST, 'hide-disabled');
  assert.deepEqual(hideMap.rowToOriginal, [0, 3, 4, 5, 6, 7]);
  assert.deepEqual(hideMap.originalToRow, [0, -1, -1, 1, 2, 3, 4, 5]);
});
test('只有 hidden 项才从正确渲染模型里消失', () => {
  const list = [{ id: 'a' }, { id: 'b', hidden: true }, { id: 'c', disabled: true }];
  const rows = buildRows(list);
  assert.deepEqual(rows.map((r) => r.id), ['a', 'c']);
  assert.equal(rows[1].grayed, true); // 禁用的 c 还在，只是灰
});

// ---- 3. 键盘导航：基于原始列表，跳过禁用和隐藏 ----

const NAV_LIST = [
  { id: 'a', label: '打开' }, // 0 可导航
  { id: 'b', label: '禁用项', disabled: true }, // 1 跳过
  { id: 'c', label: '隐藏项', hidden: true }, // 2 跳过（渲染列表里不存在）
  { id: 'd', label: '下载' }, // 3 可导航
  { id: 'e', label: '另一禁用', disabled: true }, // 4 跳过
  { id: 'f', label: '属性' }, // 5 可导航
];

test('navigableIndexes 基于原始列表，禁用与隐藏都不在其中', () => {
  assert.deepEqual(navigableIndexes(NAV_LIST), [0, 3, 5]);
  assert.equal(firstNavigable(NAV_LIST), 0);
  assert.equal(lastNavigable(NAV_LIST), 5);
  assert.equal(firstNavigable([{ disabled: true }, { hidden: true }]), -1);
});
test('向下从当前光标跳过禁用和隐藏，返回原始下标', () => {
  assert.equal(move(NAV_LIST, -1, 1).index, 0); // 刚打开：从第一个开始
  assert.equal(move(NAV_LIST, 0, 1).index, 3); // 0 -> 3（跨过 1 禁用、2 隐藏）
  assert.equal(move(NAV_LIST, 3, 1).index, 5); // 3 -> 5（跨过 4 禁用）
  assert.equal(move(NAV_LIST, 5, 1).index, 0); // 循环回头
});
test('向上反向同样跳过并循环', () => {
  assert.equal(move(NAV_LIST, -1, -1).index, 5); // 无光标向上：从最后一个开始
  assert.equal(move(NAV_LIST, 0, -1).index, 5);
  assert.equal(move(NAV_LIST, 5, -1).index, 3);
  assert.equal(move(NAV_LIST, 3, -1).index, 0);
});
test('喂 items() 装饰列表也能导航（clickable 口径兼容）', () => {
  const decorated = items(NAV_LIST);
  assert.deepEqual(navigableIndexes(decorated), [0, 3, 5]);
  assert.equal(move(decorated, 0, 1).index, 3);
});
test('handleKey 覆盖方向键 / Home / End / Esc / Enter', () => {
  assert.equal(handleKey(NAV_LIST, -1, 'ArrowDown').index, 0);
  assert.equal(handleKey(NAV_LIST, 5, 'ArrowUp').index, 3);
  assert.equal(handleKey(NAV_LIST, 2, 'Home').index, 0);
  assert.equal(handleKey(NAV_LIST, 0, 'End').index, 5);
  assert.equal(handleKey(NAV_LIST, 3, 'Escape').close, true);
  assert.equal(handleKey(NAV_LIST, 3, 'Enter').activate, true);
  assert.equal(handleKey(NAV_LIST, 1, 'Enter').activate, false); // 禁用项不激活
});

// ---- 4. 选择上下文：构建函数拿到选择集，删除文案带条数 ----

test('normalizeSelection 接受数组 / Set / Map / 数字 / 对象', () => {
  assert.deepEqual(normalizeSelection(['r1', 'r2', 'r3']), { ids: ['r1', 'r2', 'r3'], size: 3 });
  assert.equal(normalizeSelection(new Set(['a', 'b'])).size, 2);
  assert.equal(normalizeSelection(new Map([['a', 1]])).size, 1);
  assert.equal(normalizeSelection(3).size, 3);
  assert.equal(normalizeSelection({ selection: ['x', 'y'] }).size, 2);
  assert.equal(normalizeSelection({ count: 5 }).size, 5);
  assert.equal(normalizeSelection(null).size, 0);
  assert.equal(selectionSize(new Set([1, 2, 3])), 3);
});
test('选中三行：删除项文案提示数字 3', () => {
  const menu = buildContextMenu(DEFAULT_ITEMS, { selection: ['row-1', 'row-2', 'row-3'] });
  assert.equal(menu.selectionSize, 3);
  assert.equal(menu.deleteItem.id, 'delete');
  assert.equal(menu.deleteItem.label, '删除选中的 3 项');
  assert.equal(menu.deleteItem.compactLabel, '删除 3 项');
  assert.equal(menu.deleteItem.selectionCount, 3);
  assert.deepEqual(menu.deleteItem.selectionIds, ['row-1', 'row-2', 'row-3']);
  // 数字出现在主文案里，而不是单数默认文案
  assert.match(menu.deleteItem.label, /3/);
  assert.notEqual(menu.deleteItem.label, '删除');
});
test('选择集用 Set / 数组 / 条数传入结果一致', () => {
  const a = buildContextMenu(DEFAULT_ITEMS, new Set(['r1', 'r2', 'r3']));
  const b = buildContextMenu(DEFAULT_ITEMS, ['r1', 'r2', 'r3']);
  const c = buildContextMenu(DEFAULT_ITEMS, { count: 3 });
  assert.equal(a.deleteItem.label, '删除选中的 3 项');
  assert.equal(b.deleteItem.label, '删除选中的 3 项');
  assert.equal(c.deleteItem.label, '删除选中的 3 项');
});
test('不传选择上下文：删除保持默认文案「删除」', () => {
  const menu = buildContextMenu(DEFAULT_ITEMS);
  assert.equal(menu.selectionSize, 0);
  assert.equal(menu.deleteItem.label, '删除');
  const empty = buildContextMenu(DEFAULT_ITEMS, {});
  assert.equal(empty.deleteItem.label, '删除');
});
test('首参直接传选择上下文的简写也能构建默认菜单', () => {
  const menu = buildContextMenu(new Set(['a', 'b', 'c']));
  assert.equal(menu.items.length, DEFAULT_ITEMS.length);
  assert.equal(menu.selectionSize, 3);
  assert.equal(menu.deleteItem.label, '删除选中的 3 项');
});
test('别名 buildMenu / createContextMenu 与主函数同源', () => {
  assert.equal(buildMenu, buildContextMenu);
  assert.equal(createContextMenu, buildContextMenu);
});
test('自定义 countLabel 模板按条数替换；非删除项文案不动', () => {
  const list = [
    { id: 'open', label: '打开' },
    { id: 'delete', label: '删除', countLabel: '删除 {n} 条记录' },
  ];
  const menu = buildContextMenu(list, { count: 4 });
  assert.equal(menu.deleteItem.label, '删除 4 条记录');
  assert.equal(menu.items[0].label, '打开');
  // 「删除全部」这类带后缀的危险项不被自动改写
  const other = buildContextMenu([{ id: 'purge', label: '删除全部', danger: true }], { count: 3 });
  assert.equal(other.deleteItem, null);
  assert.equal(other.items[0].label, '删除全部');
});
test('formatDeleteLabel 三种口径', () => {
  assert.equal(formatDeleteLabel(0), '删除');
  assert.equal(deleteLabel(3), '删除选中的 3 项');
  assert.equal(formatDeleteLabel(3, 'compact'), '删除 3 项');
  assert.equal(formatDeleteLabel(3, 'paren'), '删除（3）');
  assert.equal(isDeleteEntry({ label: '删除' }), true);
  assert.equal(isDeleteEntry({ label: '删除全部' }), false);
});

// ---- 5. 二次确认：条数、颜色、默认焦点与审计 ----

test('删除确认规格写明条数，默认动作与初始焦点都在取消', () => {
  const spec = deleteConfirmSpec({ selection: ['r1', 'r2', 'r3'] });
  assert.equal(spec.count, 3);
  assert.equal(spec.confirm.label, '删除 3 项');
  assert.match(spec.message, /3/);
  assert.equal(spec.confirm.tone, 'danger');
  assert.equal(spec.cancel.label, '取消');
  assert.equal(spec.defaultAction, 'cancel');
  assert.equal(spec.initialFocus, 'cancel');
  assert.deepEqual(auditDeleteConfirm(spec), []);
});
test('无选择上下文时确认文案回到单数', () => {
  const spec = deleteConfirmSpec();
  assert.equal(spec.count, 0);
  assert.equal(spec.confirm.label, '删除');
  assert.deepEqual(auditDeleteConfirm(spec), []);
});
test('审计能抓到危险确认的各种失效写法', () => {
  const bad = {
    destructive: true, count: 3,
    confirm: { label: '确认', tone: 'primary' },
    cancel: { label: '取消', tone: 'neutral' },
    defaultAction: 'confirm', initialFocus: 'confirm',
  };
  const issues = auditDeleteConfirm(bad);
  for (const expected of ['missing_danger_tone', 'ambiguous_labels', 'count_missing_from_label', 'unsafe_default', 'focus_on_danger']) {
    assert.ok(issues.includes(expected), `应报 ${expected}，实际 ${issues.join(',')}`);
  }
});
test('执行闸门：未确认一条不删；确认后按选择条数删除并留日志', () => {
  const log = [];
  const blocked = executeDelete({ confirmed: false, count: 3, selectionIds: ['r1', 'r2', 'r3'], log });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'unconfirmed');
  assert.equal(blocked.deleted, 0);
  assert.equal(log.length, 1);
  const done = executeDelete({ confirmed: true, count: 3, selectionIds: ['r1', 'r2', 'r3'], log });
  assert.equal(done.ok, true);
  assert.equal(done.deleted, 3);
  assert.deepEqual(done.ids, ['r1', 'r2', 'r3']);
  assert.equal(log.length, 2);
  assert.equal(log[1].deleted, 3);
});

// ---- 6. 事件流三段：捕获关闭 + 项点击阻止冒泡 ----

test('事件图按 捕获 → 目标 → 冒泡 顺序触发并尊重 stopPropagation', () => {
  const graph = createEventGraph();
  graph.addNode('doc');
  graph.addNode('menu', 'doc');
  graph.addNode('item', 'menu');
  const order = [];
  graph.on('doc', 'click', () => order.push('doc-capture'), { capture: true });
  graph.on('menu', 'click', () => order.push('menu-capture'), { capture: true });
  graph.on('item', 'click', (event) => { event.stopPropagation(); order.push('item-target'); });
  graph.on('doc', 'click', () => order.push('doc-bubble'), { capture: false });
  const result = graph.dispatch('click', 'item');
  assert.deepEqual(order, ['doc-capture', 'menu-capture', 'item-target']); // 捕获段自上而下；冒泡被 stop 挡住
  assert.deepEqual(result.fired.map((f) => f.segment), ['capture', 'capture', 'target']);
});
test('菜单接线：点项时文档捕获判定为内部不关，项动作执行且冒泡被挡', () => {
  const actions = [];
  const wiring = createContextMenuGraph({
    items: [{ id: 'delete', label: '删除' }],
    onAction: ({ item }) => actions.push(item.id),
    onClose: (reason) => actions.push(`close:${reason}`),
  });
  const result = wiring.click('item:delete');
  assert.equal(wiring.isOpen(), true);
  assert.deepEqual(actions, ['delete']); // 没有 close
  assert.deepEqual(wiring.log.map((l) => l.phase), ['capture', 'target']);
  assert.equal(wiring.log[0].inside, true);
  assert.deepEqual(result.fired.map((f) => f.segment), ['capture', 'target']);
});
test('菜单接线：点外部时文档捕获关闭，随后冒泡监听仍到达文档', () => {
  const events = [];
  const wiring = createContextMenuGraph({
    items: [{ id: 'delete', label: '删除' }],
    onClose: (reason) => events.push(`close:${reason}`),
  });
  wiring.click('outside');
  assert.equal(wiring.isOpen(), false);
  assert.deepEqual(events, ['close:outside']);
  const phases = wiring.log.map((l) => l.phase);
  assert.deepEqual(phases, ['capture', 'capture', 'bubble']); // 判定 + 关闭动作 + 文档冒泡
  assert.equal(wiring.log[0].inside, false);
});
test('菜单空白根点击算内部，不关', () => {
  const wiring = createContextMenuGraph({ items: [{ id: 'delete' }] });
  wiring.click('menu');
  assert.equal(wiring.isOpen(), true);
  assert.deepEqual(wiring.log.map((l) => l.phase), ['capture', 'bubble']);
});
test('clickPlan 纯顺序判定与事件图一致', () => {
  const itemPlan = clickPlan({ target: 'item:delete', item: { id: 'delete' } });
  assert.equal(itemPlan.closed, false);
  assert.equal(itemPlan.action, 'delete');
  assert.deepEqual(itemPlan.order.map((o) => o.phase), ['capture', 'target']);
  const outsidePlan = clickPlan({ target: 'outside' });
  assert.equal(outsidePlan.closed, true);
  assert.equal(outsidePlan.reason, 'outside');
  assert.deepEqual(outsidePlan.order.map((o) => o.phase), ['capture', 'bubble']);
  assert.equal(clickPlan({ target: 'menu' }).closed, false);
});

// ---- 7. 确定性重放：同一份点击跑两遍给同样的菜单项与动作 ----

const NARRATIVE_EVENTS = [
  { type: 'open', x: 1872, y: 1000, view: { width: 1920, height: 1080 }, context: { selection: ['r1', 'r2', 'r3'] } },
  { type: 'keydown', key: 'ArrowDown' },
  { type: 'keydown', key: 'ArrowDown' },
  { type: 'keydown', key: 'ArrowDown' },
  { type: 'keydown', key: 'ArrowDown' },
  { type: 'keydown', key: 'ArrowDown' }, // 光标 -1 -> 0 -> 1 -> 2 -> 3 -> 4（删除）
  { type: 'item-click', id: 'delete' },
  { type: 'confirm', accepted: true },
];

test('叙事全链路：右下角定位、三选文案、方向键到删除、确认删 3 条', () => {
  const run = replay(NARRATIVE_EVENTS);
  const open = run.trace[0];
  assert.equal(open.pos.left, 1696);
  assert.equal(open.pos.top, 708); // 默认尺寸 10 行 × 36 + 12 = 372
  assert.equal(open.selectionSize, 3);
  assert.equal(open.deleteLabel, '删除选中的 3 项');
  assert.deepEqual(open.labels[4], '删除选中的 3 项');
  const downs = run.trace.filter((t) => t.type === 'keydown' && t.key === 'ArrowDown');
  assert.deepEqual(downs.map((t) => t.cursor), [0, 1, 2, 3, 4]);
  assert.equal(downs[4].label, '删除');
  const click = run.trace.find((t) => t.type === 'item-click');
  assert.equal(click.action, 'request-delete');
  assert.equal(click.count, 3);
  assert.equal(click.confirmLabel, '删除 3 项');
  assert.equal(run.final.deleted.length, 3);
  assert.deepEqual(run.final.deleted, ['r1', 'r2', 'r3']);
  assert.equal(run.final.open, false);
  assert.equal(run.final.closedReason, 'confirmed');
  assert.equal(run.final.deleteLog.length, 1);
  assert.equal(run.final.deleteLog[0].deleted, 3);
});
test('同一份事件重放两次，轨迹与最终状态逐字段相同（无残留状态）', () => {
  const r1 = replay(NARRATIVE_EVENTS);
  const r2 = replay(NARRATIVE_EVENTS);
  assert.deepEqual(r1.trace, r2.trace);
  assert.deepEqual(r1.final, r2.final);
  // 再跑第三遍也一样
  assert.deepEqual(replay(NARRATIVE_EVENTS).trace, r1.trace);
});
test('重放：点外部先关闭，之后的项点击不产生动作（顺序由事件流决定）', () => {
  const trace = replay([
    { type: 'open', context: { selection: ['a', 'b', 'c'] } },
    { type: 'document-click', target: 'outside' },
    { type: 'item-click', id: 'delete' },
  ]).trace;
  assert.equal(trace[1].closed, true);
  assert.equal(trace[1].reason, 'outside');
  assert.equal(trace[2].ok, false);
  assert.equal(trace[2].reason, 'menu_closed');
});
test('重放：文档捕获判定点在菜单内时不关闭，项点击照常请求删除', () => {
  const { trace, final } = replay([
    { type: 'open', context: { count: 3 } },
    { type: 'document-click', target: 'item:delete' },
    { type: 'item-click', id: 'delete' },
  ]);
  assert.equal(trace[1].closed, false);
  assert.equal(trace[2].action, 'request-delete');
  assert.equal(final.open, true); // 还停在确认前
  assert.equal(final.pendingConfirm.count, 3);
});
test('重放：Esc 关闭', () => {
  const { trace, final } = replay([{ type: 'open' }, { type: 'keydown', key: 'Escape' }]);
  assert.equal(trace[1].closed, true);
  assert.equal(final.closedReason, 'esc');
  assert.equal(final.open, false);
});
test('重放：确认被取消时不删除，菜单仍在', () => {
  const { trace, final } = replay([
    { type: 'open', context: { count: 3 } },
    { type: 'item-click', id: 'delete' },
    { type: 'confirm', accepted: false },
  ]);
  assert.equal(trace[2].reason, 'cancelled');
  assert.equal(final.deleted.length, 0);
  assert.equal(final.open, true);
  assert.equal(final.pendingConfirm, null);
});
test('重放：没有待确认时确认事件被拒', () => {
  const trace = replay([{ type: 'open' }, { type: 'confirm', accepted: true }]).trace;
  assert.equal(trace[1].ok, false);
  assert.equal(trace[1].reason, 'no_pending_confirm');
});
test('重放：点到禁用项 / 隐藏项分别给出原因且不执行', () => {
  const { trace } = replay(
    [
      { type: 'open' },
      { type: 'item-click', index: 1 },
      { type: 'item-click', index: 2 },
    ],
    { items: NAV_LIST },
  );
  assert.equal(trace[1].ok, false);
  assert.equal(trace[1].reason, 'disabled');
  assert.equal(trace[2].ok, false);
  assert.equal(trace[2].reason, 'hidden');
});
test('重放：普通项点击立即执行其动作', () => {
  const { trace, final } = replay([{ type: 'open' }, { type: 'item-click', id: 'open' }]);
  assert.equal(trace[1].ok, true);
  assert.equal(trace[1].executed, 'open');
  assert.equal(final.lastAction.id, 'open');
});

// ---- 8. 两种策略的误点率与可用性仿真 ----

test('mulberry32 同种子序列确定', () => {
  const a = mulberry32(123);
  const b = mulberry32(123);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.notEqual(mulberry32(1)(), mulberry32(2)());
});
test('事故夹具：纯记忆点击第五行，gray 命中删除，hide 命中第七项（彻底删除）', () => {
  const gray = evaluateClick(STORY_LIST, STRATEGIES.GRAY, { rememberedRow: 5, jitter: 0 });
  assert.equal(gray.outcome, 'hit');
  assert.equal(gray.originalIndex, 4);
  assert.equal(gray.rowId, 'delete');
  const hide = evaluateClick(STORY_LIST, STRATEGIES.HIDE, { rememberedRow: 5, jitter: 0 });
  assert.equal(hide.outcome, 'misdelete');
  assert.equal(hide.originalIndex, 6); // 原始第七项
  assert.equal(hide.rowId, 'purge');
});
test('带 ±1 抖动时 gray 也可能落到相邻行，但落到灰项是安全落空', () => {
  const blocked = evaluateClick(STORY_LIST, STRATEGIES.GRAY, { rememberedRow: 2, jitter: 0 });
  // 第五行记忆口径之外：第 2 行在 gray 布局里是 disabled 的 open-new
  assert.equal(blocked.outcome, 'blocked');
  assert.equal(blocked.rowId, 'open-new');
});
test('compareStrategies 结果确定且两种策略指标自洽', () => {
  const opts = { trials: 2000, seed: 20261208 };
  const r1 = compareStrategies(opts);
  const r2 = compareStrategies(opts);
  assert.deepEqual(r1, r2);
  for (const key of [STRATEGIES.GRAY, STRATEGIES.HIDE]) {
    const s = r1.strategies[key];
    const sum = s.hitRate + s.misclickRate + s.blockedRate + s.missRate;
    assert.ok(Math.abs(sum - 1) < 0.002, `${key} 率之和应约为 1，实际 ${sum}`);
    assert.ok(s.usability >= 0 && s.usability <= 1);
  }
  // 纯记忆口径下 gray 必须 100% 命中（行位完全稳定）
  assert.equal(r1.exactMemory[STRATEGIES.GRAY].hitRate, 1);
  assert.equal(r1.exactMemory[STRATEGIES.GRAY].misclickRate, 0);
});
test('仿真结论：置灰保位的误点率更低、可用性更高', () => {
  const r = compareStrategies({ trials: 8000, seed: 42 });
  assert.ok(r.strategies.gray.misclickRate < r.strategies['hide-disabled'].misclickRate);
  assert.ok(r.strategies.gray.usability > r.strategies['hide-disabled'].usability);
  assert.ok(r.exactMemory.gray.misclickRate < r.exactMemory['hide-disabled'].misclickRate);
  assert.ok(r.delta.misclickRateImprovement > 0.5); // 纯布局错位带来的误点差是量级差异
  assert.match(r.conclusion, /置灰保位/);
});
test('simulateStrategy 单策略入口可用', () => {
  const s = simulateStrategy({ strategy: STRATEGIES.GRAY, trials: 500, seed: 9 });
  assert.equal(s.trials, 500);
  assert.ok(typeof s.usability === 'number');
});
test('结论常量固定', () => {
  assert.equal(METRICS.positionRule, 'clamp_min');
  assert.equal(METRICS.flipRule, 'computed_lt_pointer');
  assert.equal(METRICS.disabledRule, 'gray_keep_slot');
  assert.equal(METRICS.hiddenRule, 'remove_only_hidden');
  assert.equal(METRICS.keyboardSource, 'original_list');
  assert.equal(METRICS.outsideClosePhase, 'capture');
  assert.equal(METRICS.itemClickPropagation, 'stop');
  assert.equal(METRICS.confirmShowsCount, true);
  assert.equal(METRICS.replayDeterministic, true);
});
