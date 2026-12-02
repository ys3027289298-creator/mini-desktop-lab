#!/usr/bin/env node
// shortcut 解耦改造的端到端演示与自检：
//   node shortcut/demo.mjs
//
// 对应反馈里的完整设计链：
//   1) 复现旧故障：快捷键绑在菜单项上，菜单灰掉（enabled=false）时快捷键被压制，
//      而菜单点击走动作直连仍可用；
//   2) 单独维护快捷键表、与菜单项解耦；菜单与快捷键从同一个状态源派生；
//   3) 菜单与表各注册一次同一组合 → 跨源冲突被检测并收敛为每键一次注册；
//   4) 平台映射由「平台标准修饰键表」定出（darwin=Cmd，其余=Ctrl），不是字符串替换；
//   5) 容量式子：可用 = 候选 − 系统/其它应用已占用；差越小冲突概率越高；
//      线性/精确碰撞模型偏差 ≤ 20%；
//   6) 焦点判定：应用内快捷键后台不触发；全局只允许 safe 动作，delete 类危险动作强制应用内；
//   7) 两种绑定方式按冲突数 + 维护成本排序，选中独立权威表；
//   8) 同一套按键序列重放两次，逐事件响应完全一致。
//
// 任何自检失败以非零码退出；证据写入 artifacts/shortcut-decouple-report.json。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatAccelerator,
  canonical,
  platformCanonical,
  capacityReport,
  collisionModels,
  compareBindingStrategies,
  createHotkeyBackend,
  createShortcutSystem,
  enumerateCandidateCombinations,
  findRegistrationConflicts,
  unifyBindings,
} from './src/shortcut.mjs';
import { buildMenu, buildMenuFromBindings, applyActionState } from '../menu/src/menu.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reportPath = path.join(here, '..', 'artifacts', 'shortcut-decouple-report.json');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, error: String(err?.message ?? err) });
    console.error(`  FAIL  ${name}\n        ${err?.message ?? err}`);
  }
}
function section(title) {
  console.log(`\n=== ${title} ===`);
}

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  checksPassed: 0,
  checksFailed: 0,
  failures,
  conclusions: {},
};

// ── 1) 复现旧故障：快捷键挂在菜单项的启用状态上 ──────────────────────────────
section('1. 旧链路复现：菜单灰 → 绑在菜单项上的快捷键死，菜单点击仍可用');

let oldSaveCalls = 0;
const oldMenu = [{ id: 'save', label: 'Save', accel: 'Ctrl+S', enabled: false }]; // 失焦/状态过期导致灰掉
// 旧实现的分发方式：顺着菜单树找绑定，并且以菜单项 enabled 为闸门
function oldMenuBoundDispatch(menu, accel) {
  const want = canonical(accel);
  for (const it of menu) {
    if (it.accel && canonical(it.accel) === want) {
      if (it.enabled === false) return { fired: false, reason: 'menu-disabled' };
      oldSaveCalls += 1; // 旧链路里处理函数挂在菜单项上
      return { fired: true, id: it.id };
    }
  }
  return { fired: false, reason: 'no-menu-item' };
}
const oldKeyResult = oldMenuBoundDispatch(oldMenu, 'Ctrl+S');
// 菜单点击路径：用户点菜单时菜单被重新求值/聚焦，动作直接执行（所以“点菜单能用”）
function oldMenuClick(id) {
  if (id === 'save') oldSaveCalls += 1;
}
oldMenuClick('save');
console.log(`  旧快捷键 Ctrl+S → ${JSON.stringify(oldKeyResult)}；菜单点击后保存计数=${oldSaveCalls}`);
check('旧链路：菜单灰着时快捷键被压制（用户反馈的故障）', () => {
  assert.equal(oldKeyResult.fired, false);
  assert.equal(oldKeyResult.reason, 'menu-disabled');
  assert.equal(oldSaveCalls, 1); // 只有点击那次生效
});

// 字符串替换的平台映射在别名面前直接失效
const naiveReplace = 'Control+S'.replace('Ctrl', 'Cmd');
const tableMapped = formatAccelerator('Control+S', 'darwin');
console.log(`  朴素 replace('Ctrl','Cmd') 处理 'Control+S' → '${naiveReplace}'（未映射）；标准表映射 → '${tableMapped}'`);
check('字符串替换认不出 Control 别名，标准修饰键表可以', () => {
  assert.equal(naiveReplace, 'Control+S');
  assert.equal(tableMapped, 'Cmd+S');
});
report.conclusions.registration = {
  oldCoupledDispatch: oldKeyResult,
  naiveReplaceAliasFailure: naiveReplace,
  tableDrivenAliasMapping: tableMapped,
};

// ── 2) 平台映射表：三个平台的标准主修饰键 ────────────────────────────────────
section('2. 平台映射规则：标准修饰键表（darwin=Cmd/meta，win32/linux=Ctrl/ctrl）');

const platformMatrix = ['darwin', 'win32', 'linux'].map((platform) => ({
  platform,
  ctrlS: formatAccelerator('Ctrl+S', platform),
  ctrlShiftS: formatAccelerator('Ctrl+Shift+S', platform),
  cmdK: formatAccelerator('Cmd+K', platform),
  canonicalCtrlS: platformCanonical('Ctrl+S', platform),
}));
for (const row of platformMatrix) {
  console.log(`  ${row.platform.padEnd(7)} Ctrl+S → 显示 "${row.ctrlS}" / 注册键 ${row.canonicalCtrlS}；Ctrl+Shift+S → "${row.ctrlShiftS}"；Cmd+K → "${row.cmdK}"`);
}
check('darwin 映射为 Cmd+S / meta+s；win32、linux 为 Ctrl+S / ctrl+s', () => {
  assert.deepEqual(platformMatrix.map((r) => [r.platform, r.ctrlS, r.canonicalCtrlS]), [
    ['darwin', 'Cmd+S', 'meta+s'],
    ['win32', 'Ctrl+S', 'ctrl+s'],
    ['linux', 'Ctrl+S', 'ctrl+s'],
  ]);
});
check('菜单构建复用同一张表（buildMenu 不再 replace）', () => {
  assert.equal(buildMenu([{ id: 's', accel: 'Ctrl+S' }], { platform: 'darwin' })[0].accel, 'Cmd+S');
  assert.equal(buildMenu([{ id: 's', accel: 'Ctrl+S' }], { platform: 'win32' })[0].accel, 'Ctrl+S');
});
report.conclusions.platformMapping = platformMatrix;

// ── 3) 容量公式与冲突概率 ─────────────────────────────────────────────────────
section('3. 可用快捷键容量：候选 − 已占用；差越小冲突概率越高');

// 系统与其它应用已占用的组合表：20 条原始记录里含 2 条别名/大小写重复，
// 归一到候选宇宙后是 18 个不同组合。
const occupiedRaw = [
  'Ctrl+T', 'Ctrl+G', 'Ctrl+H', 'Ctrl+W', 'Ctrl+N', 'Ctrl+O',
  'Ctrl+D', 'Ctrl+E', 'Ctrl+R', 'Ctrl+M', 'Ctrl+I', 'Ctrl+K',
  'Ctrl+L', 'Ctrl+J', 'Ctrl+F', 'Ctrl+P', 'Ctrl+Q', 'Ctrl+A',
  'ctrl+t', 'Control+G', // 与上面的 Ctrl+T / Ctrl+G 等价（大小写/别名）
];
const occupied = occupiedRaw;
const capacity = capacityReport(occupied, { platform: 'linux' });
const formulaAvailable = capacity.candidateCount - capacity.occupiedCount;
console.log(`  候选宇宙 ${capacity.candidateCount} 个；表内不同占用 ${capacity.occupiedCount} 个`
  + `（原始 ${occupied.length} 条含别名/重复）；式子：${capacity.candidateCount} − ${capacity.occupiedCount} = ${formulaAvailable}`);
console.log(`  占用密度 p=${capacity.occupiedDensity.toFixed(4)}，风险带=${capacity.riskBand}；仍可用的 Ctrl 组合示例：${capacity.availableCombinations.filter((c) => c.startsWith('ctrl+')).slice(0, 6).join(', ')}`);
check('容量式子成立：available = candidates − occupied（归一后计数）', () => {
  assert.equal(capacity.candidateCount, enumerateCandidateCombinations().length);
  assert.equal(capacity.occupiedCount, 18); // 20 条原始记录里 2 条等价重复
  assert.equal(capacity.availableCount, formulaAvailable);
  assert.equal(capacity.candidateCount, 396); // 36 主键 × 11 修饰集（去重排序后）
  assert.equal(capacity.availableCount, 378);
});
check('差越小风险越高：18 占用的密度高于 1 占用', () => {
  const dense = capacityReport(occupied, { platform: 'linux' });
  const sparse = capacityReport(['Ctrl+T'], { platform: 'linux' });
  assert.ok(dense.occupiedDensity > sparse.occupiedDensity);
  assert.ok(dense.availableCount < sparse.availableCount);
});
const riskGrid = [0.05, 0.02, 0.01, 0.005, 0.002].map((p) => {
  const m = collisionModels(3, p);
  return { p, linear: Number(m.linear.toFixed(5)), exact: Number(m.exact.toFixed(5)), errorPct: Number(m.linearErrorPct.toFixed(3)) };
});
for (const row of riskGrid) {
  console.log(`  p=${String(row.p).padEnd(6)} n=3 → 线性风险 ${row.linear}，精确 ${row.exact}，偏差 ${row.errorPct}%`);
}
check('线性近似相对精确模型的偏差全部 ≤ 两成', () => {
  assert.ok(riskGrid.every((r) => r.errorPct <= 20));
});
report.conclusions.capacity = {
  candidateCount: capacity.candidateCount,
  occupiedCount: capacity.occupiedCount,
  availableCount: capacity.availableCount,
  occupiedDensity: capacity.occupiedDensity,
  riskBand: capacity.riskBand,
  riskGrid,
  withinTwentyPercent: riskGrid.every((r) => r.errorPct <= 20),
};

// ── 4) 跨来源冲突：菜单 + 表各注册一次 → 收敛为每键一次 ──────────────────────
section('4. 跨来源冲突检测与统一收敛');

const storyActions = [
  { id: 'save', label: 'Save', accel: 'Ctrl+S', danger: 'safe', scope: 'app' },
  { id: 'undo', label: 'Undo', accel: 'Ctrl+Z', danger: 'safe', scope: 'app' },
  { id: 'redo', label: 'Redo', accel: 'Ctrl+Y', danger: 'safe', scope: 'app' },
  { id: 'copy', label: 'Copy', accel: 'Ctrl+C', danger: 'safe', scope: 'app' },
  { id: 'paste', label: 'Paste', accel: 'Ctrl+V', danger: 'safe', scope: 'app' },
  { id: 'delete', label: 'Delete', accel: 'Delete', danger: 'dangerous', scope: 'app' },
];
const storyMenu = [{
  id: 'file', label: 'File', submenu: storyActions.map((a) => ({ id: a.id, label: a.label, accel: a.accel })),
}];

const conflicts = findRegistrationConflicts({ menu: storyMenu, table: storyActions, platform: 'linux' });
const unified = unifyBindings({ menu: storyMenu, table: storyActions, platform: 'linux' });
console.log(`  检测到跨来源/内部冲突组 ${conflicts.length} 个；统一计划注册条目 ${unified.registrations} 个；被表取代的菜单条目 ${unified.superseded.length} 个`);

// 旧的双注册方式：菜单先注册，表再注册同组合 → 系统只认第一个
const naiveBackend = createHotkeyBackend();
const menuRegs = storyMenu[0].submenu.map((it) => naiveBackend.register(canonical(it.accel), `menu:${it.id}`));
const tableRegs = storyActions.map((a) => naiveBackend.register(canonical(a.accel), `table:${a.id}`));
const doubleFailures = tableRegs.filter((r) => !r.ok);
console.log(`  双注册模拟：菜单注册 ${menuRegs.every((r) => r.ok) ? '全部成功' : '有失败'}；表的第二次注册失败 ${doubleFailures.length}/${tableRegs.length}（系统只响应菜单那个）`);

// 收敛后的方式：只按统一计划注册一次
const unifiedBackend = createHotkeyBackend();
const unifiedRegs = unified.plan.map((p) => unifiedBackend.register(p.key, `${p.owner}:${p.id}`));
console.log(`  收敛计划注册：${unifiedRegs.filter((r) => r.ok).length}/${unifiedRegs.length} 成功，后端占用 ${unifiedBackend.size()} 个组合`);
check('菜单与表同 6 组合 → 6 组跨源冲突', () => assert.equal(conflicts.length, 6));
check('统一后每键只注册一次，计划 6 条且全部注册成功', () => {
  assert.equal(unified.registrations, 6);
  assert.equal(unified.superseded.length, 6);
  assert.ok(unifiedRegs.every((r) => r.ok));
});
check('朴素双注册下表的 6 次注册全部被系统拒绝（P2 缺陷复现）', () => {
  assert.equal(doubleFailures.length, 6);
  assert.ok(doubleFailures.every((r) => r.reason === 'occupied'));
});
report.conclusions.conflictUnification = {
  conflictGroups: conflicts.length,
  unifiedRegistrations: unified.registrations,
  supersededMenuEntries: unified.superseded.length,
  naiveDoubleRegistrationFailures: doubleFailures.length,
  unifiedRegistrationOk: unifiedRegs.every((r) => r.ok),
};

// ── 5) 单一状态源 + 焦点门 + 危险分级 ─────────────────────────────────────────
section('5. 单一状态源、焦点判定与危险度分级');

const storyLog = [];
const system = createShortcutSystem({
  platform: 'linux',
  focused: true,
  actions: storyActions.map((a) => ({ ...a, handler: () => storyLog.push(a.id) })),
  occupied: occupied,
});

// 菜单视图直接由权威表 + 状态源派生
const derivedMenu = buildMenuFromBindings(system.table, system.state, { platform: 'linux' });
console.log(`  派生菜单 ${derivedMenu.length} 项；示例：${derivedMenu.map((m) => `${m.id}(${m.accel},enabled=${m.enabled})`).join(' ')}`);

const seq = ['Ctrl+S', 'Ctrl+Z', 'Delete'];
const focusedReplay = system.replay(seq);
console.log(`  前台重放 ${seq.join(' → ')}：响应 ${focusedReplay.responses.map((r) => `${r.id}:${r.fired}`).join(' ')}；调用日志 [${focusedReplay.calls}]`);
check('前台：save/undo/delete 三个应用内动作全部触发', () => {
  assert.ok(focusedReplay.responses.every((r) => r.fired));
  assert.deepEqual(focusedReplay.calls, ['save', 'undo', 'delete']);
});

// 切到其它应用：后台重放同一序列
system.resetLog();
system.setFocused(false);
const backgroundReplay = system.replay(seq);
console.log(`  后台重放同一序列：${backgroundReplay.responses.map((r) => `${r.id}:${r.reason ?? 'fired'}`).join(' ')}；调用日志 [${backgroundReplay.calls}]`);
check('后台：应用内快捷键全部 not-focused 且零调用（不打断其它应用）', () => {
  assert.deepEqual(backgroundReplay.responses.map((r) => r.reason), ['not-focused', 'not-focused', 'not-focused']);
  assert.deepEqual(backgroundReplay.calls, []);
});

// 全局安全动作在后台仍可用（系统级注册语义），危险动作不允许全局
const globalLog = [];
const globalSys = createShortcutSystem({
  platform: 'linux', focused: false,
  actions: [
    { id: 'show-window', label: 'Show window', accel: 'Ctrl+Alt+W', danger: 'safe', scope: 'global', handler: () => globalLog.push('show-window') },
  ],
});
const globalResult = globalSys.trigger('Ctrl+Alt+W');
const dangerousGlobal = globalSys.table.add({ id: 'evil-delete', accel: 'Ctrl+D', danger: 'dangerous', scope: 'global' });
console.log(`  后台全局安全动作 Ctrl+Alt+W → fired=${globalResult.fired}；危险动作申请全局 → reason=${dangerousGlobal.reason}`);
check('全局 safe 动作后台可触发；dangerous 动作注册全局被拒 dangerous-global', () => {
  assert.equal(globalResult.fired, true);
  assert.deepEqual(globalLog, ['show-window']);
  assert.equal(dangerousGlobal.ok, false);
  assert.equal(dangerousGlobal.reason, 'dangerous-global');
});

// 单一状态源反例：关闭文档后菜单灰 + 快捷键 disabled，严格一致
let docSaves = 0;
const docSys = createShortcutSystem({
  platform: 'linux',
  actions: [{ id: 'save', accel: 'Ctrl+S', handler: () => { docSaves += 1; } }],
  canDo: (_a, ctx) => ctx.documentOpen,
});
const docMenu = buildMenuFromBindings(docSys.table, docSys.state);
assert.equal(docMenu[0].enabled, true);
docSys.trigger('Ctrl+S');
docSys.setDocumentOpen(false);
const greyMenu = applyActionState(docMenu, docSys.state);
const blocked = docSys.trigger('Ctrl+S');
console.log(`  关闭文档后：菜单 save.enabled=${greyMenu[0].enabled}，快捷键响应 reason=${blocked.reason}，保存计数=${docSaves}`);
check('同一状态源：菜单灰与快捷键 disabled 同时出现，处理函数不调用', () => {
  assert.equal(greyMenu[0].enabled, false);
  assert.equal(blocked.fired, false);
  assert.equal(blocked.reason, 'disabled');
  assert.equal(docSaves, 1);
});

// mac 端到端：配置写 Ctrl+S，darwin 下按 Cmd+S 事件命中
const macLog = [];
const macSys = createShortcutSystem({
  platform: 'darwin',
  actions: [{ id: 'save', accel: 'Ctrl+S', handler: () => macLog.push('save') }],
});
const macEvent = macSys.handleKeyEvent({ metaKey: true, key: 'S' });
const macMenu = buildMenu([{ id: 'save', label: 'Save', accel: 'Ctrl+S' }], { platform: 'darwin' });
console.log(`  mac：注册键=${macSys.table.get('save').key} 显示=${macSys.table.get('save').display}；Cmd+S 事件 fired=${macEvent.fired}；菜单 accel=${macMenu[0].accel}`);
check('mac 用户按 Cmd+S（meta 事件）能命中配置里的 Ctrl+S 角色绑定', () => {
  assert.equal(macEvent.fired, true);
  assert.deepEqual(macLog, ['save']);
  assert.equal(macMenu[0].accel, 'Cmd+S');
});
report.conclusions.focusAndDanger = {
  focusedReplay: focusedReplay.responses.map((r) => ({ id: r.id, fired: r.fired })),
  backgroundReplay: backgroundReplay.responses.map((r) => ({ id: r.id, reason: r.reason })),
  globalSafeFiresInBackground: globalResult.fired,
  dangerousGlobalRejected: dangerousGlobal.reason,
  singleSourceDisabled: { menuEnabled: greyMenu[0].enabled, shortcutReason: blocked.reason },
  macCmdEventFired: macEvent.fired,
};

// ── 6) 两种绑定方式对照排序 ────────────────────────────────────────────────────
section('6. 绑定方式对照：冲突数 + 维护成本排序');

const comparison1 = compareBindingStrategies({ menu: storyMenu, actions: storyActions, platform: 'linux' });
const comparison2 = compareBindingStrategies({ menu: storyMenu, actions: storyActions, platform: 'linux' });
for (const s of comparison1.strategies) {
  console.log(`  ${s.id.padEnd(22)} 未决冲突=${String(s.unresolvedConflicts).padStart(2)} 维护成本=${String(s.maintenanceCost).padStart(2)}`
    + `（编辑点 ${s.costBreakdown.editPoints} / 同步链 ${s.costBreakdown.syncLinks} / 耦合点 ${s.costBreakdown.couplingPoints}）`);
}
console.log(`  排序：${comparison1.ranking.map((r) => `${r.rank}.${r.id}`).join(' < ')} → 选择 ${comparison1.recommendation}`);
check('排序选中独立权威表，且重算两次报告 deepEqual（确定性）', () => {
  assert.equal(comparison1.recommendation, 'table-authoritative');
  assert.deepEqual(comparison1, comparison2);
  assert.deepEqual(comparison1.ranking.map((r) => r.id), ['table-authoritative', 'inline-menu', 'table-dual-write']);
});
report.conclusions.bindingChoice = {
  strategies: comparison1.strategies.map((s) => ({
    id: s.id, unresolvedConflicts: s.unresolvedConflicts, maintenanceCost: s.maintenanceCost,
    costBreakdown: s.costBreakdown,
  })),
  ranking: comparison1.ranking,
  recommendation: comparison1.recommendation,
  deterministicRecompute: JSON.stringify(comparison1) === JSON.stringify(comparison2),
};

// ── 7) 序列重放确定性 ─────────────────────────────────────────────────────────
section('7. 同一套按键序列重放两次：响应完全一致');

function freshReplay() {
  const log = [];
  const sys = createShortcutSystem({
    platform: 'linux',
    actions: [
      { id: 'save', accel: 'Ctrl+S', handler: () => log.push('save') },
      { id: 'save-as', accel: 'Ctrl+Shift+S', handler: () => log.push('save-as') },
      { id: 'undo', accel: 'Ctrl+Z', handler: () => log.push('undo') },
    ],
  });
  const sequence = ['Ctrl+S', { ctrlKey: true, shiftKey: true, key: 'S' }, 'Ctrl+Z', 'Ctrl+Q'];
  return { sys, log, sequence, result: sys.replay(sequence) };
}
const runA = freshReplay();
const runB = freshReplay();
const runA2 = runA.sys.replay(runA.sequence);
const replayEqualAcrossSystems = JSON.stringify(runA.result.responses) === JSON.stringify(runB.result.responses)
  && JSON.stringify(runA.result.calls) === JSON.stringify(runB.result.calls);
const replayEqualSameSystem = JSON.stringify(runA2.responses) === JSON.stringify(runA.result.responses);
console.log(`  序列：${JSON.stringify(runA.sequence)}`);
console.log(`  系统 A 响应：${JSON.stringify(runA.result.responses.map((r) => [r.id ?? null, r.fired, r.reason ?? null]))}`);
console.log(`  两个同构系统重放一致=${replayEqualAcrossSystems}；同系统第二次重放一致=${replayEqualSameSystem}；调用日志=${JSON.stringify(runA.result.calls)}`);
check('跨系统两次重放的响应与调用日志一致', () => {
  assert.ok(replayEqualAcrossSystems);
  assert.deepEqual(runB.result.responses, runA.result.responses);
  assert.deepEqual(runB.result.calls, runA.result.calls);
});
check('同一系统重放两次的逐事件响应一致', () => {
  assert.ok(replayEqualSameSystem);
  assert.deepEqual(runA2.responses, runA.result.responses);
});
report.replayDeterministic = {
  sequence: runA.sequence,
  responses: runA.result.responses,
  calls: runA.result.calls,
  acrossSystemsEqual: replayEqualAcrossSystems,
  sameSystemTwiceEqual: replayEqualSameSystem,
};

// ── 汇总与证据落盘 ───────────────────────────────────────────────────────────
report.checksPassed = passed;
report.checksFailed = failed;
report.withinTwentyPercent = report.conclusions.capacity.withinTwentyPercent
  && riskGrid.every((r) => r.errorPct <= 20);
report.allGreen = failed === 0;

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`\n=== 结果：${passed} 项通过，${failed} 项失败 ===`);
console.log(`证据报告：${reportPath}`);
if (failed > 0) {
  console.error('存在失败自检：');
  for (const f of failures) console.error(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
console.log('全部自检通过。');
