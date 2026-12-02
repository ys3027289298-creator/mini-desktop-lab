
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAccelerator,
  canonical,
  toPlatform,
  PLATFORM_STANDARD_MODIFIER,
  platformModifierTable,
  formatAccelerator,
  platformCanonical,
  keyEventToAccelerator,
  capacityCounts,
  conflictRiskFromGap,
  capacityReport,
  collisionModels,
  scopeAllowedForDanger,
  resolveScope,
  normalizeAction,
  createBindingTable,
  collectMenuBindings,
  findRegistrationConflicts,
  unifyBindings,
  createHotkeyBackend,
  compareBindingStrategies,
  createActionState,
  createShortcutSystem,
  enumerateCandidateCombinations,
} from '../src/shortcut.mjs';

// ── 1. 平台映射：由平台标准修饰键表定出，不是字符串替换 ──────────────────────

test('平台标准修饰键表：darwin 主键是 Cmd(meta)，win32/linux 是 Ctrl(ctrl)', () => {
  assert.equal(PLATFORM_STANDARD_MODIFIER.darwin.primary, 'meta');
  assert.equal(PLATFORM_STANDARD_MODIFIER.darwin.labels.meta, 'Cmd');
  assert.equal(PLATFORM_STANDARD_MODIFIER.win32.primary, 'ctrl');
  assert.equal(PLATFORM_STANDARD_MODIFIER.linux.primary, 'ctrl');
  assert.equal(platformModifierTable('darwin').labels.meta, 'Cmd');
  assert.equal(platformModifierTable('nope').primary, 'ctrl'); // 未知平台回退 linux
});

test('显示映射：darwin 的 Ctrl+S 显示为 Cmd+S，win32/linux 保持 Ctrl+S', () => {
  assert.equal(formatAccelerator('Ctrl+S', 'darwin'), 'Cmd+S');
  assert.equal(formatAccelerator('Ctrl+S', 'win32'), 'Ctrl+S');
  assert.equal(formatAccelerator('Ctrl+S', 'linux'), 'Ctrl+S');
});

test('别名 Control 与组合顺序都经解析器归一（字符串 replace 做不到）', () => {
  assert.equal(formatAccelerator('Control+Shift+S', 'darwin'), 'Cmd+Shift+S');
  assert.equal(formatAccelerator('shift+control+b', 'darwin'), 'Cmd+Shift+B');
  assert.equal(formatAccelerator('Cmd+K', 'linux'), 'Ctrl+K');
  assert.equal(formatAccelerator('Command+Option+P', 'darwin'), 'Cmd+Option+P');
});

test('非法组合的平台映射返回 null', () => {
  assert.equal(formatAccelerator('', 'darwin'), null);
  assert.equal(formatAccelerator('Ctrl+A+B', 'linux'), null);
  assert.equal(platformCanonical('Ctrl+K', 'darwin'), 'meta+k');
  assert.equal(platformCanonical('Cmd+K', 'linux'), 'ctrl+k');
  assert.deepEqual(toPlatform('Ctrl+K', 'darwin').mods, ['meta']);
  assert.deepEqual(toPlatform('Cmd+K', 'linux').mods, ['ctrl']);
});

test('键盘事件按同一套平台映射还原 canonical 键', () => {
  assert.equal(keyEventToAccelerator({ ctrlKey: true, shiftKey: true, key: 'S' }, 'linux'), 'ctrl+shift+s');
  assert.equal(keyEventToAccelerator({ metaKey: true, key: 'S' }, 'darwin'), 'meta+s');
  assert.equal(keyEventToAccelerator({ ctrlKey: true, key: 'Shift' }, 'linux'), null); // 纯修饰键
  assert.equal(keyEventToAccelerator({ code: 'KeyS', ctrlKey: true }, 'linux'), 'ctrl+s');
});

// ── 2. 容量公式：候选 − 已占用 = 可用；差越小冲突概率越高 ─────────────────────

test('容量计数严格按式子 available = candidates - occupied', () => {
  const c = capacityCounts({ candidates: 100, occupied: 12 });
  assert.equal(c.candidateCount, 100);
  assert.equal(c.occupiedCount, 12);
  assert.equal(c.availableCount, 88);
  assert.equal(c.gap, 88);
  assert.ok(Math.abs(c.occupiedDensity - 0.12) < 1e-12);
  assert.deepEqual(capacityCounts({ candidates: [1, 2, 3], occupied: ['a', 'b'] }).availableCount, 1);
});

test('占用超出候选宇宙时夹到 0，不出现负数', () => {
  assert.equal(capacityCounts({ candidates: 3, occupied: 9 }).availableCount, 0);
  assert.equal(conflictRiskFromGap({ candidateCount: 100, gap: 0 }), 1);
  assert.equal(conflictRiskFromGap({ candidateCount: 100, gap: 100 }), 0);
});

test('差越小冲突风险越高（单调）', () => {
  const risks = [100, 80, 50, 20, 0].map((gap) => conflictRiskFromGap({ candidateCount: 100, gap }));
  for (let i = 1; i < risks.length; i++) assert.ok(risks[i] >= risks[i - 1]);
  assert.deepEqual(risks, [0, 0.2, 0.5, 0.8, 1]);
});

test('容量报告归一别名/重复占用，且同一份表重算两次完全一致', () => {
  const occupied = ['Ctrl+S', 'ctrl+s', 'Control+S', 'Ctrl+A'];
  const r1 = capacityReport(occupied, { platform: 'linux' });
  const r2 = capacityReport(occupied, { platform: 'linux' });
  assert.equal(r1.occupiedCount, 2); // 三个 Ctrl+S 等价，只算一个
  assert.equal(r1.candidateCount, enumerateCandidateCombinations().length);
  assert.ok(r1.availableCombinations.includes('ctrl+b'));
  assert.ok(!r1.availableCombinations.includes('ctrl+s'));
  assert.deepEqual(r1.availableCombinations, r2.availableCombinations);
  assert.deepEqual(r1, r2);
});

test('线性碰撞模型与精确模型在低 p 区间偏差不超过两成', () => {
  for (const p of [0.01, 0.005, 0.002, 0.001]) {
    const m = collisionModels(3, p);
    assert.ok(m.linearErrorPct <= 20, `p=${p} 偏差 ${m.linearErrorPct}%`);
    assert.ok(m.linear >= m.exact - 1e-12); // 线性近似是上界
  }
});

// ── 3. 危险度分级与作用域策略 ────────────────────────────────────────────────

test('只有无害(safe)动作允许全局；危险(dangerous)动作只能应用内', () => {
  assert.equal(scopeAllowedForDanger('safe', 'global'), true);
  assert.equal(scopeAllowedForDanger('safe', 'app'), true);
  assert.equal(scopeAllowedForDanger('dangerous', 'app'), true);
  assert.equal(scopeAllowedForDanger('dangerous', 'global'), false);
});

test('resolveScope 把误标 global 的危险动作强制收回 app', () => {
  assert.equal(resolveScope({ danger: 'dangerous', scope: 'global' }), 'app');
  assert.equal(resolveScope({ danger: 'safe', scope: 'global' }), 'global');
  assert.equal(resolveScope({ scope: 'app' }), 'app');
});

test('normalizeAction 拒绝危险动作注册全局，并产出平台映射记录', () => {
  const bad = normalizeAction({ id: 'delete', accel: 'Ctrl+D', danger: 'dangerous', scope: 'global' });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'dangerous-global');
  const good = normalizeAction({ id: 'save', accel: 'Ctrl+S', danger: 'safe', scope: 'global' }, { platform: 'darwin' });
  assert.equal(good.ok, true);
  assert.equal(good.record.key, 'meta+s');
  assert.equal(good.record.display, 'Cmd+S');
  assert.equal(good.record.scope, 'global');
  assert.equal(normalizeAction({ id: 'x', accel: '' }).reason, 'invalid');
});

test('独立快捷键表：注册成功、等价组合冲突、重复 id/非法/危险全局被拒', () => {
  const t = createBindingTable([
    { id: 'save', accel: 'Ctrl+S', handler: () => {} },
    { id: 'undo', accel: 'Ctrl+Z', danger: 'safe', scope: 'global' },
  ], { platform: 'linux' });
  assert.equal(t.size(), 2);
  assert.equal(t.add({ id: 'save2', accel: 'ctrl+s' }).reason, 'conflict');
  assert.equal(t.add({ id: 'save', accel: 'Ctrl+P' }).reason, 'duplicate-id');
  assert.equal(t.add({ id: 'bad', accel: 'A+B+C' }).reason, 'invalid');
  assert.equal(t.add({ id: 'del', accel: 'Ctrl+D', danger: 'dangerous', scope: 'global' }).reason, 'dangerous-global');
  assert.equal(t.idOfKey('ctrl+s'), 'save');
  assert.deepEqual(t.keys(), ['ctrl+s', 'ctrl+z']);
  // 四次被拒：等价组合冲突、重复 id、非法组合、危险动作全局
  assert.deepEqual(t.rejected().map((r) => r.reason), [
    'conflict', 'duplicate-id', 'invalid', 'dangerous-global',
  ]);
});

// ── 4. 跨来源冲突检测与统一收敛 ───────────────────────────────────────────────

const legacyMenu = [
  {
    id: 'file', label: 'File',
    submenu: [
      { id: 'save', label: 'Save', accel: 'Ctrl+S' },
      { id: 'save-dup', label: 'Save copy', accel: 'ctrl+s' }, // 菜单内 canonical 重复
      { id: 'delete', label: 'Delete', accel: 'Delete' },
    ],
  },
];
const tableActions = [
  { id: 'save', accel: 'Ctrl+S', danger: 'safe', scope: 'app', handler: () => {} },
  { id: 'delete', accel: 'Delete', danger: 'dangerous', scope: 'app', handler: () => {} },
];

test('collectMenuBindings 递归收集子菜单并带路径', () => {
  const bs = collectMenuBindings(legacyMenu);
  assert.equal(bs.length, 3);
  assert.equal(bs[0].source, 'menu');
  assert.equal(bs[0].path, 'file/save');
  assert.equal(bs[1].key, 'ctrl+s'); // 大小写归一
});

test('findRegistrationConflicts 同时抓到菜单内部重复与菜单↔表跨源重复', () => {
  const conflicts = findRegistrationConflicts({ menu: legacyMenu, table: tableActions });
  const keys = conflicts.map((c) => c.key).sort();
  assert.deepEqual(keys, ['ctrl+s', 'delete']);
  const saveConflict = conflicts.find((c) => c.key === 'ctrl+s');
  const sources = saveConflict.sources.map((s) => `${s.source}:${s.id}`).sort();
  assert.deepEqual(sources, ['menu:save', 'menu:save-dup', 'table:save']);
  const deleteConflict = conflicts.find((c) => c.key === 'delete');
  assert.equal(deleteConflict.sources.length, 2);
});

test('unifyBindings 收敛为每键一次注册：表为权威，菜单同键被取代', () => {
  const u = unifyBindings({ menu: legacyMenu, table: tableActions });
  assert.equal(u.registrations, 2); // ctrl+s 与 delete 各一个计划条目
  assert.deepEqual(u.plan.map((p) => p.key), ['ctrl+s', 'delete']);
  const savePlan = u.plan.find((p) => p.key === 'ctrl+s');
  assert.equal(savePlan.owner, 'table');
  assert.equal(savePlan.id, 'save');
  const supersededIds = u.superseded.map((s) => s.menuId).sort();
  assert.deepEqual(supersededIds, ['delete', 'save', 'save-dup']);
});

test('系统热键后端：同组合第二次注册失败，系统只认第一个注册者', () => {
  const backend = createHotkeyBackend();
  const first = backend.register('ctrl+s', 'menu:save');
  const second = backend.register('ctrl+s', 'table:save');
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'occupied');
  assert.equal(backend.ownerOf('ctrl+s'), 'menu:save');
  assert.equal(backend.register('ctrl+z', 'table:undo').ok, true);
  assert.equal(backend.size(), 2);
});

test('收敛后的计划逐个注册后端全部成功（不再重复注册）', () => {
  const u = unifyBindings({ menu: legacyMenu, table: tableActions });
  const backend = createHotkeyBackend();
  const results = u.plan.map((p) => backend.register(p.key, `${p.owner}:${p.id}`));
  assert.ok(results.every((r) => r.ok));
  assert.equal(backend.size(), u.plan.length);
});

// ── 5. 两种绑定方式对照：冲突数 + 维护成本排序 ───────────────────────────────

const comparisonMenu = [
  {
    id: 'file', label: 'File', submenu: [
      { id: 'save', label: 'Save', accel: 'Ctrl+S' },
      { id: 'undo', label: 'Undo', accel: 'Ctrl+Z' },
      { id: 'redo', label: 'Redo', accel: 'Ctrl+Y' },
      { id: 'copy', label: 'Copy', accel: 'Ctrl+C' },
      { id: 'paste', label: 'Paste', accel: 'Ctrl+V' },
      { id: 'delete', label: 'Delete', accel: 'Delete' },
    ],
  },
];
const comparisonActions = [
  { id: 'save', label: 'Save', accel: 'Ctrl+S', danger: 'safe', scope: 'app' },
  { id: 'undo', label: 'Undo', accel: 'Ctrl+Z', danger: 'safe', scope: 'app' },
  { id: 'redo', label: 'Redo', accel: 'Ctrl+Y', danger: 'safe', scope: 'app' },
  { id: 'copy', label: 'Copy', accel: 'Ctrl+C', danger: 'safe', scope: 'app' },
  { id: 'paste', label: 'Paste', accel: 'Ctrl+V', danger: 'safe', scope: 'app' },
  { id: 'delete', label: 'Delete', accel: 'Delete', danger: 'dangerous', scope: 'app' },
];

test('对照计算：内联 6 绑定/6 耦合点/成本 12；双写跨源冲突 6/成本 36；权威表成本 6', () => {
  const r = compareBindingStrategies({ menu: comparisonMenu, actions: comparisonActions });
  const byId = Object.fromEntries(r.strategies.map((s) => [s.id, s]));
  assert.equal(byId['inline-menu'].bindingSites, 6);
  assert.equal(byId['inline-menu'].couplingPoints, 6);
  assert.equal(byId['inline-menu'].maintenanceCost, 12); // 6 edit + 6 coupling
  assert.equal(byId['table-dual-write'].syncLinks, 6);
  assert.equal(byId['table-dual-write'].crossSourceConflicts, 6);
  assert.equal(byId['table-dual-write'].unresolvedConflicts, 6);
  assert.equal(byId['table-dual-write'].maintenanceCost, 36); // 12 edit + 18 sync + 6 coupling
  assert.equal(byId['table-authoritative'].bindingSites, 6);
  assert.equal(byId['table-authoritative'].syncLinks, 0);
  assert.equal(byId['table-authoritative'].couplingPoints, 0);
  assert.equal(byId['table-authoritative'].maintenanceCost, 6);
  assert.equal(byId['table-authoritative'].reconciledCrossSource, 6);
});

test('按（未决冲突数, 维护成本）排序，选中独立权威表；主方案排序也是表优先', () => {
  const r = compareBindingStrategies({ menu: comparisonMenu, actions: comparisonActions });
  assert.equal(r.recommendation, 'table-authoritative');
  assert.equal(r.recommendedApproach, 'separate-shortcut-table');
  assert.deepEqual(r.ranking.map((x) => x.id), ['table-authoritative', 'inline-menu', 'table-dual-write']);
  assert.deepEqual(r.primaryRanking, ['table-authoritative', 'inline-menu']);
  const table = r.strategies.find((s) => s.id === 'table-authoritative');
  const inline = r.strategies.find((s) => s.id === 'inline-menu');
  assert.ok(table.unresolvedConflicts <= inline.unresolvedConflicts);
  assert.ok(table.maintenanceCost < inline.maintenanceCost);
});

test('对照结果是纯函数：同一输入重算两次报告完全一致', () => {
  const a = compareBindingStrategies({ menu: comparisonMenu, actions: comparisonActions });
  const b = compareBindingStrategies({ menu: comparisonMenu, actions: comparisonActions });
  assert.deepEqual(a, b);
  assert.equal(a.fingerprint, b.fingerprint);
});

test('菜单自身有重复时内联方案冲突数上升，权威表仍被选中', () => {
  const messyMenu = [{
    id: 'f', label: 'F', submenu: [
      { id: 'a', label: 'A', accel: 'Ctrl+S' },
      { id: 'b', label: 'B', accel: 'Ctrl+S' },
    ],
  }];
  const r = compareBindingStrategies({ menu: messyMenu, actions: [{ id: 'a', accel: 'Ctrl+S' }] });
  const inline = r.strategies.find((s) => s.id === 'inline-menu');
  assert.equal(inline.conflicts, 1);
  assert.equal(r.recommendation, 'table-authoritative');
});

// ── 6. 单一状态源 + 焦点判定 + 确定性重放 ────────────────────────────────────

test('动作状态源：显式禁用与 canDo 策略是菜单和分发的唯一判定', () => {
  const state = createActionState(
    [{ id: 'save', accel: 'Ctrl+S' }, { id: 'delete', accel: 'Delete', danger: 'dangerous' }],
    { canDo: (a, ctx) => (a.id === 'save' ? ctx.documentOpen : true) },
  );
  assert.equal(state.isEnabled('save'), true);
  state.setDocumentOpen(false);
  assert.equal(state.isEnabled('save'), false);
  assert.deepEqual(state.derive('save'), { enabled: false, reason: 'disabled' });
  state.setEnabled('save', true); // 显式覆盖优先
  assert.equal(state.isEnabled('save'), true);
  assert.equal(state.isEnabled('missing'), false);
});

function recorderActions() {
  const log = [];
  return {
    log,
    actions: [
      { id: 'save', label: 'Save', accel: 'Ctrl+S', scope: 'app', danger: 'safe', handler: () => log.push('save') },
      { id: 'save-as', label: 'Save As', accel: 'Ctrl+Shift+S', scope: 'app', danger: 'safe', handler: () => log.push('save-as') },
      { id: 'undo', label: 'Undo', accel: 'Ctrl+Z', scope: 'app', danger: 'safe', handler: () => log.push('undo') },
      { id: 'delete', label: 'Delete', accel: 'Delete', scope: 'app', danger: 'dangerous', handler: () => log.push('delete') },
      { id: 'show-window', label: 'Show', accel: 'Ctrl+Alt+W', scope: 'global', danger: 'safe', handler: () => log.push('show-window') },
    ],
  };
}

test('聚焦时应用内快捷键正常触发，未注册组合返回 unbound', () => {
  const { actions, log } = recorderActions();
  const sys = createShortcutSystem({ actions, platform: 'linux', focused: true });
  const r = sys.trigger('Ctrl+S');
  assert.equal(r.fired, true);
  assert.equal(r.id, 'save');
  assert.equal(log.length, 1);
  assert.equal(sys.trigger('Ctrl+Q').fired, false);
  assert.equal(sys.trigger('Ctrl+Q').reason, 'unbound');
});

test('共享状态禁用时菜单与快捷键一致地不可用（不会菜单灰着键还能按）', () => {
  const { actions, log } = recorderActions();
  const sys = createShortcutSystem({ actions, platform: 'linux' });
  sys.state.setEnabled('save', false);
  const r = sys.trigger('Ctrl+S');
  assert.equal(r.fired, false);
  assert.equal(r.reason, 'disabled');
  assert.equal(log.length, 0);
});

test('焦点门：后台时应用内快捷键被吞掉且不调处理函数，回到前台恢复', () => {
  const { actions, log } = recorderActions();
  const sys = createShortcutSystem({ actions, platform: 'linux', focused: true });
  sys.setFocused(false);
  const rSave = sys.trigger('Ctrl+S');
  const rDelete = sys.trigger('Delete');
  assert.equal(rSave.fired, false);
  assert.equal(rSave.reason, 'not-focused');
  assert.equal(rSave.scope, 'app');
  assert.equal(rDelete.reason, 'not-focused');
  assert.equal(log.length, 0);
  sys.setFocused(true);
  assert.equal(sys.trigger('Ctrl+S').fired, true);
  assert.deepEqual(log, ['save']);
});

test('全局安全动作不受焦点门限制：后台也触发（系统级注册的语义）', () => {
  const { actions, log } = recorderActions();
  const sys = createShortcutSystem({ actions, platform: 'linux', focused: false });
  const r = sys.trigger('Ctrl+Alt+W');
  assert.equal(r.fired, true);
  assert.equal(r.scope, 'global');
  assert.deepEqual(log, ['show-window']);
});

test('mac 平台：配置写 Ctrl+S，darwin 下 Cmd+S 事件命中同一动作', () => {
  const log = [];
  const sys = createShortcutSystem({
    platform: 'darwin',
    actions: [{ id: 'save', accel: 'Ctrl+S', handler: () => log.push('save') }],
  });
  assert.equal(sys.table.get('save').key, 'meta+s');
  assert.equal(sys.table.get('save').display, 'Cmd+S');
  const r = sys.handleKeyEvent({ metaKey: true, key: 'S' });
  assert.equal(r.fired, true);
  assert.deepEqual(log, ['save']);
});

test('同一套按键序列重放两次：两个同构系统的逐事件响应与调用日志完全一致', () => {
  const seq = ['Ctrl+S', { ctrlKey: true, shiftKey: true, key: 'S' }, 'Ctrl+Z', 'Ctrl+Q'];
  const a = recorderActions();
  const b = recorderActions();
  const sysA = createShortcutSystem({ actions: a.actions, platform: 'linux' });
  const sysB = createShortcutSystem({ actions: b.actions, platform: 'linux' });
  const ra = sysA.replay(seq);
  const rb = sysB.replay(seq);
  assert.deepEqual(rb.responses, ra.responses);
  assert.deepEqual(rb.calls, ra.calls);
  assert.deepEqual(ra.calls, ['save', 'save-as', 'undo']);
  assert.equal(ra.responses[3].reason, 'unbound');
  // 同一系统再重放一次，响应序列仍然相同
  const ra2 = sysA.replay(seq);
  assert.deepEqual(ra2.responses, ra.responses);
});

test('后台重放同一序列：全部应用内动作返回 not-focused 且零调用', () => {
  const seq = ['Ctrl+S', 'Ctrl+Z', 'Delete', 'Ctrl+Alt+W'];
  const { actions, log } = recorderActions();
  const sys = createShortcutSystem({ actions, platform: 'linux', focused: false });
  const { responses, calls } = sys.replay(seq);
  assert.deepEqual(responses.map((r) => r.reason), ['not-focused', 'not-focused', 'not-focused', undefined]);
  assert.equal(responses[3].fired, true); // 全局 show-window
  assert.deepEqual(calls, ['show-window']);
  assert.deepEqual(log, ['show-window']);
});

test('系统附带容量报告且候选宇宙确定性生成', () => {
  const sys = createShortcutSystem({ actions: [], occupied: ['Ctrl+S'], platform: 'linux' });
  assert.ok(sys.capacity.candidateCount > 0);
  assert.equal(sys.capacity.occupiedCount, 1);
  const again = capacityReport(['Ctrl+S'], { platform: 'linux' });
  assert.deepEqual(sys.capacity.availableCombinations, again.availableCombinations);
});
