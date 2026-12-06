#!/usr/bin/env node
// 快捷键安全改造的端到端演示与自检：
//   node shortcut/demo-safety.mjs
//
// 对应反馈链条：
//   1) 复现事故：Ctrl+Shift+D 同时注册主题切换与清空草稿，后注册者静默覆盖；
//   2) 注册唯一性：同一组合只能出现一次，冲突当场被拒并指名占用者；
//   3) 系统保留：清单在 artifacts/reserved-hotkeys.json，按平台+版本筛选，后台加载；
//   4) 用户改键：实时校验、指名冲突、保存按钮与校验同源；
//   5) 误触防护：确认形态由操作破坏性定出，危险操作不绑单键；
//   6) 平台差异：同一组合在三平台显示与注册键各不相同；
//   7) 无障碍：读屏占键时仍有菜单/命令面板替代入口；
//   8) 作用域取舍：全局 vs 应用内，按可用性与冲突面两个指标算一次；
//   9) 确定性重放：同一串按键重放两次给同样的动作。
//
// 任何自检失败以非零码退出；证据写入 artifacts/hotkey-safety-report.json。

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createShortcutRegistry,
  createRegistry,
  createReservedLoader,
  loadReservedConfig,
  formatAccelerator,
  platformCanonical,
  confirmationFor,
  isSingleKey,
  alternativesFor,
  compareScopes,
} from './src/shortcut.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(here, '..', 'artifacts', 'reserved-hotkeys.json');
const reportPath = path.join(here, '..', 'artifacts', 'hotkey-safety-report.json');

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
  checksPassed: 0,
  checksFailed: 0,
  failures,
  conclusions: {},
};

// ── 1) 复现旧行为：后注册者静默覆盖 ──────────────────────────────────────────
section('1. 旧行为复现：后注册者静默覆盖，两条提示都还在');

// 事故里那一版注册表：直接按 canonical 键覆盖，没有冲突检查。
// 注意仓库里的 createRegistry 已经有半道检查（见下方），这里复现的是
// “注册前什么都不查、后写覆盖先写”的那条旧链路。
function naiveRegistry() {
  const map = new Map();
  return {
    register(combo, fn) { map.set(platformCanonical(combo, 'linux'), fn); return { ok: true }; },
    trigger(combo) { const fn = map.get(platformCanonical(combo, 'linux')); if (!fn) return { fired: false }; fn(); return { fired: true }; },
    list() { return [...map.keys()].sort(); },
  };
}

const legacy = naiveRegistry();
let legacyThemes = 0;
let legacyClears = 0;
legacy.register('Ctrl+Shift+D', () => { legacyThemes += 1; });
const overwrite = legacy.register('Ctrl+Shift+D', () => { legacyClears += 1; });
console.log(`旧注册表第二次注册：ok=${overwrite.ok}（没有冲突提示，后写者覆盖）`);
legacy.trigger('Ctrl+Shift+D');
console.log(`按 Ctrl+Shift+D → 主题切换被调 ${legacyThemes} 次，草稿清空被调 ${legacyClears} 次`);
console.log(`旧注册表里的键：${JSON.stringify(legacy.list())}（只剩一个，另一条提示却还在界面上）`);
check('旧行为确实静默覆盖：先注册的函数再也调不到', () => {
  assert.equal(legacyThemes, 0);
  assert.equal(legacyClears, 1);
});
console.log('仓库基线 createRegistry 已经会拒绝第二次注册，但不指名占用者、也不覆盖系统保留/改键/误触：');
const baseline = createRegistry();
baseline.register('Ctrl+Shift+D', () => {});
console.log(`  createRegistry 第二次注册 → reason=${baseline.register('Ctrl+Shift+D', () => {}).reason}（没有 existing 名称）`);

// ── 2) 注册唯一性：冲突拒绝并指名占用者 ─────────────────────────────────────
section('2. 新注册表：同一组合只能出现一次，冲突点名占用者');

const r = createShortcutRegistry();
let themes = 0;
let clears = 0;
const themeRes = r.register({
  id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe', scope: 'app',
  menuPath: '视图/外观/主题', handler() { themes += 1; },
});
const clearRes = r.register({
  id: 'draft.clear', label: '清空今日草稿', accel: 'Ctrl+Shift+D', danger: 'irreversible', scope: 'app',
  menuPath: '文件/草稿', handler() { clears += 1; },
});
console.log(`主题注册：ok=${themeRes.ok}`);
console.log(`草稿注册：ok=${clearRes.ok} reason=${clearRes.reason}`);
console.log(`提示：${clearRes.message}`);
console.log(`可见快捷键：${JSON.stringify(r.visibleAccelerators().map((x) => [x.id, x.accel]))}`);

check('冲突被拒、占用人被指名', () => {
  assert.equal(themeRes.ok, true);
  assert.equal(clearRes.ok, false);
  assert.equal(clearRes.reason, 'conflict');
  assert.equal(clearRes.conflictWith, 'theme.toggle');
  assert.match(clearRes.message, /切换主题/);
});
check('界面上只剩一条提示，不会显示两条同键提示', () => {
  assert.deepEqual(r.visibleAccelerators().map((x) => x.id), ['theme.toggle']);
});
check('按 Ctrl+Shift+D 只换主题，草稿不动', () => {
  r.trigger('Ctrl+Shift+D');
  assert.equal(themes, 1);
  assert.equal(clears, 0);
});

// ── 3) 系统保留清单：本地配置 + 平台/版本 + 后台加载 ─────────────────────────
section('3. 系统保留清单：本地配置、按平台与版本筛选、启动时后台加载');

const loaded = await loadReservedConfig(configPath, { platform: 'linux', osVersion: '6.12' });
console.log(`清单加载：ok=${loaded.ok}，linux@6.12 适用条目 ${loaded.entries.length} 条`);
console.log(`其中：${loaded.entries.map((e) => `${e.combo}(${e.note})`).join('、')}`);
check('清单来自本地配置，不是写死在代码里', () => {
  assert.equal(loaded.ok, true);
  assert.ok(loaded.entries.length >= 3);
});
check('版本范围生效：until 6.5 的条目在 6.12 上被剔除', () => {
  const names = loaded.entries.map((e) => e.combo);
  assert.ok(!names.includes('Ctrl+Alt+Shift+D'));
  assert.ok(names.includes('Ctrl+Space'));
});
const loadedOld = await loadReservedConfig(configPath, { platform: 'linux', osVersion: '6.4' });
check('同一条目在 6.4 上仍保留（版本感知而非一刀切）', () => {
  assert.ok(loadedOld.entries.some((e) => e.combo === 'Ctrl+Alt+Shift+D'));
});

const guard = createShortcutRegistry({ reserved: loaded.entries });
const reservedTry = guard.register({ id: 'ime.toggle', label: '输入法切换', accel: 'Ctrl+Space', danger: 'safe' });
console.log(`注册 Ctrl+Space：ok=${reservedTry.ok} reason=${reservedTry.reason}；${reservedTry.message}`);
check('系统保留组合被拒，提示说明为什么', () => {
  assert.equal(reservedTry.ok, false);
  assert.equal(reservedTry.reason, 'system-reserved');
  assert.equal(reservedTry.reservedBy, '输入法切换');
});

const loader = createReservedLoader({ path: configPath, platform: 'win32', osVersion: '10.0' });
loader.start();
console.log(`后台加载 start() 返回后状态：${loader.status}`);
const pending = createShortcutRegistry({ reserved: loader });
const pendingTry = pending.register({ id: 'x', label: 'X', accel: 'Win+L', danger: 'safe' });
await loader.ready();
console.log(`加载完成状态=${loader.status}；加载期间注册 Win+L：${pendingTry.reason}`);
check('加载未完成时暂缓注册，完成后按保留清单拒绝', () => {
  assert.equal(pendingTry.reason, 'reserved-pending');
  assert.equal(loader.status, 'ready');
  assert.equal(platformCanonical('Win+L', 'win32'), 'ctrl+l'); // linux 视角下 Win 即主修饰角色
  assert.equal(pending.register({ id: 'y', label: 'Y', accel: 'Win+L', danger: 'safe' }).reason, 'system-reserved');
});

// ── 4) 用户改键：实时校验、指名冲突、保存按钮同源 ─────────────────────────────
section('4. 用户改键：每敲一个组合就校验，保存按钮与校验同源');

const rebind = createShortcutRegistry({ reserved: loaded.entries });
rebind.register({ id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe' });
rebind.register({ id: 'save', label: '保存文档', accel: 'Ctrl+S', danger: 'safe' });
for (const candidate of ['Ctrl+Shift+D', 'Ctrl+Space', 'Ctrl+Alt+S']) {
  const v = rebind.validateRebind('save', candidate);
  console.log(`尝试改成 ${candidate} → ${v.ok ? '可保存' : '不可保存：' + v.message}`);
}
check('改键冲突当场指名对方功能', () => {
  const v = rebind.validateRebind('save', 'Ctrl+Shift+D');
  assert.equal(v.conflictWith, 'theme.toggle');
  assert.match(v.message, /切换主题/);
});
check('保存按钮可点态与实时校验同源', () => {
  assert.equal(rebind.canSaveRebind('save', 'Ctrl+Shift+D'), false);
  assert.equal(rebind.canSaveRebind('save', 'Ctrl+Space'), false); // 系统保留
  assert.equal(rebind.canSaveRebind('save', 'Ctrl+Alt+S'), true);
});
check('提交冲突改键后旧键未被破坏', () => {
  assert.equal(rebind.rebind('save', 'Ctrl+Shift+D').ok, false);
  assert.equal(rebind.getByAccel('Ctrl+S').id, 'save');
});

// ── 5) 误触防护：确认形态由破坏性定出 ────────────────────────────────────────
section('5. 误触防护：破坏性决定确认形态，危险操作不绑单键');

console.log(`safe 确认形态      = ${JSON.stringify(confirmationFor('safe'))}`);
console.log(`destructive 确认形态 = ${JSON.stringify(confirmationFor('destructive'))}`);
console.log(`irreversible 确认形态 = ${JSON.stringify(confirmationFor('irreversible'))}`);
check('不可撤销操作要求按住更久，不够不触发', () => {
  const g = createShortcutRegistry();
  let n = 0;
  g.register({ id: 'draft.clear', accel: 'Ctrl+Alt+Shift+D', danger: 'irreversible', handler() { n += 1; } });
  const early = g.trigger('Ctrl+Alt+Shift+D', { heldMs: 120 });
  assert.equal(early.reason, 'needs-hold');
  assert.equal(early.requiredMs, 800);
  assert.equal(n, 0);
  assert.equal(g.trigger('Ctrl+Alt+Shift+D', { heldMs: 900 }).fired, true);
});
check('删除类危险操作不允许绑单键', () => {
  const g = createShortcutRegistry();
  assert.equal(g.register({ id: 'd', accel: 'Delete', danger: 'irreversible' }).reason, 'unsafe-single-key');
  assert.equal(isSingleKey('Delete'), true);
});

// ── 6) 平台差异：三段式配置 ──────────────────────────────────────────────────
section('6. 平台差异：同一组合在三平台显示与注册键各自定');

for (const platform of ['darwin', 'win32', 'linux']) {
  console.log(`${platform.padEnd(7)} 显示 ${formatAccelerator('Ctrl+Shift+S', platform).padEnd(14)} 注册键 ${platformCanonical('Ctrl+Shift+S', platform)}`);
}
check('同一组合三平台显示不同、注册键不同', () => {
  assert.deepEqual(
    ['darwin', 'win32', 'linux'].map((p) => formatAccelerator('Ctrl+Shift+S', p)),
    ['Cmd+Shift+S', 'Ctrl+Shift+S', 'Ctrl+Shift+S'],
  );
  assert.deepEqual(
    ['darwin', 'win32', 'linux'].map((p) => platformCanonical('Ctrl+Shift+S', p)),
    ['meta+shift+s', 'ctrl+shift+s', 'ctrl+shift+s'],
  );
});

// ── 7) 无障碍：读屏占键时的替代入口 ──────────────────────────────────────────
section('7. 无障碍：读屏占键，仍有菜单/命令面板入口');

const a11y = createShortcutRegistry({ reserved: loaded.entries });
a11y.register({
  id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe',
  menuPath: '视图/外观/主题', handler() {},
});
console.log(`替代入口：${JSON.stringify(a11y.alternativesFor('theme.toggle'))}`);
console.log(`从菜单触发：${JSON.stringify(a11y.invoke('theme.toggle', { via: 'menu' }))}`);
check('每个动作至少有命令面板入口，有菜单路径时优先菜单', () => {
  assert.deepEqual(alternativesFor({ id: 'a', label: 'A' }).map((x) => x.kind), ['palette']);
  assert.deepEqual(a11y.alternativesFor('theme.toggle').map((x) => x.kind), ['menu', 'palette']);
});
check('组合键收不到时替代入口照常触发；系统保留的改键仍被拦', () => {
  assert.equal(a11y.invoke('theme.toggle', { via: 'menu' }).fired, true);
  assert.equal(a11y.validateRebind('theme.toggle', 'Ctrl+Space').reason, 'system-reserved');
});

// ── 8) 作用域取舍：可用性 vs 冲突面 ──────────────────────────────────────────
section('8. 作用域取舍：全局 vs 应用内，两指标各算一次');

const scopeActions = [
  { id: 'save', label: '保存', accel: 'Ctrl+S', danger: 'safe' },
  { id: 'theme', label: '切主题', accel: 'Ctrl+Shift+D', danger: 'safe' },
  { id: 'finding', label: '定位', accel: 'Ctrl+F', danger: 'safe' },
];
const decision = compareScopes(scopeActions, { reserved: [], occupied: ['Ctrl+F'], focusFraction: 0.75, maxConflictRate: 0.02 });
console.log(`应用内：可用性=${decision.options.app.availability.toFixed(2)} 冲突面=${decision.options.app.conflictSurface}`);
console.log(`全局：  可用性=${decision.options.global.availability.toFixed(2)} 冲突面=${decision.options.global.conflictSurface}`);
console.log(`结论：${decision.recommendation}（${decision.reason}）`);
check('应用内可用性=聚焦比例，冲突面不含其它应用占用', () => {
  assert.equal(decision.options.app.availability, 0.75);
  assert.equal(decision.options.app.conflictSurface, 0);
});
check('全局可用性更高但冲突面更大', () => {
  assert.equal(decision.options.global.availability, 1);
  assert.equal(decision.options.global.conflictSurface, 1);
});
check('两指标复算一致（同输入同输出）', () => {
  assert.equal(
    decision.options.global.fingerprint,
    compareScopes(scopeActions, { reserved: [], occupied: ['Ctrl+F'], focusFraction: 0.75, maxConflictRate: 0.02 }).options.global.fingerprint,
  );
});

// ── 9) 确定性重放：同一串按键重放两次给同样的动作 ─────────────────────────────
section('9. 确定性重放：同一串按键两次给同样的动作');

const seq = [
  { accel: 'Ctrl+Shift+D' },
  { accel: 'Ctrl+Alt+Shift+D', heldMs: 100 },
  { accel: 'Ctrl+Alt+Shift+D', heldMs: 900 },
  { accel: 'Ctrl+Space' },
];
const reps = createShortcutRegistry({ reserved: loaded.entries });
reps.register({ id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe' });
reps.register({ id: 'draft.clear', label: '清空草稿', accel: 'Ctrl+Alt+Shift+D', danger: 'irreversible' });
const first = reps.replay(seq);
const second = reps.replay(seq);
console.log(`第一次：${first.map((x) => x.fired ? `触发:${x.id}` : `拒绝:${x.reason}`).join(' | ')}`);
console.log(`两次逐项相同：${JSON.stringify(first) === JSON.stringify(second)}`);
check('重放两次响应完全一致', () => {
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((x) => x.fired), [true, false, true, false]);
});

// ── 10) 三项指标的解析值 vs 演示实测 ──────────────────────────────────────────
section('10. 指标：冲突检查 / 保留清单 / 误触防护（误差 ≤ 20%）');

// 「误差」定义为 |实测 − 解析| / 解析，解析值由输入直接导出，不含经验系数。
function errorPct(analytic, measured) {
  if (analytic === 0) return measured === 0 ? 0 : Infinity;
  return Math.abs(measured - analytic) / analytic * 100;
}

// 冲突检查：固定 8 次注册里 3 次是与已占用组合重复，解析期望 = 3 次被拒。
const conflictAttempts = [
  { id: 'a', label: 'A', accel: 'Ctrl+A', danger: 'safe' },
  { id: 'b', label: 'B', accel: 'Ctrl+B', danger: 'safe' },
  { id: 'c', label: 'C', accel: 'Ctrl+C', danger: 'safe' },
  { id: 'd', label: 'D', accel: 'Ctrl+A', danger: 'safe' }, // 重复
  { id: 'e', label: 'E', accel: 'ctrl+b', danger: 'safe' }, // 别名+大小写重复
  { id: 'f', label: 'F', accel: 'Control+C', danger: 'safe' }, // 别名重复（与 C 同键）
  { id: 'g', label: 'G', accel: 'Ctrl+G', danger: 'safe' },
  { id: 'h', label: 'H', accel: 'Ctrl+H', danger: 'safe' },
];
const cr = createShortcutRegistry();
const conflictOut = conflictAttempts.map((a) => cr.register(a));
const analyticReject = 3;
const measuredReject = conflictOut.filter((x) => !x.ok).length;
const conflictErr = errorPct(analyticReject, measuredReject);
console.log(`冲突检查：解析期望拒绝 ${analyticReject} 次，实测拒绝 ${measuredReject} 次，误差 ${conflictErr.toFixed(1)}%`);
check('冲突检查误差 ≤ 20%', () => {
  assert.ok(conflictErr <= 20, `误差 ${conflictErr}%`);
  assert.equal(cr.visibleAccelerators().length, 5); // 8 次注册只剩 5 个不同键
});

// 保留清单：解析期望 = 配置文件里平台+版本筛选后的条目数；实测 = 被拒绝的条目数。
const reservedProfile = { platform: 'linux', osVersion: '6.12' };
const expectedReserved = (await loadReservedConfig(configPath, reservedProfile)).entries;
const rr = createShortcutRegistry({ reserved: expectedReserved });
const reservedAttempts = expectedReserved.map((e, i) => ({ id: `r${i}`, label: e.combo, accel: e.combo, danger: 'safe' }));
const measuredBlocked = reservedAttempts.filter((a) => !rr.register(a).ok).length;
const reservedErr = errorPct(expectedReserved.length, measuredBlocked);
console.log(`保留清单：解析期望拦截 ${expectedReserved.length} 条，实测拦截 ${measuredBlocked} 条，误差 ${reservedErr.toFixed(1)}%`);
check('保留清单误差 ≤ 20%', () => {
  assert.ok(reservedErr <= 20, `误差 ${reservedErr}%`);
});

// 误触防护：解析期望 = 单键危险 2 次 + 二次确认缺省 1 次 + 按住不足 1 次 = 4 次被拦。
const mr = createShortcutRegistry();
mr.register({ id: 'safe.help', accel: 'F1', danger: 'safe', handler() {} });
mr.register({ id: 'block.delete', accel: 'Ctrl+Shift+Del', danger: 'destructive', handler() {} });
mr.register({ id: 'draft.clear', accel: 'Ctrl+Alt+Shift+D', danger: 'irreversible', handler() {} });
let misfireCalls = 0;
mr.register({ id: 'counted', accel: 'Ctrl+Alt+K', danger: 'irreversible', handler() { misfireCalls += 1; } });
mr.register({ id: 'unused', accel: 'Ctrl+Alt+U', danger: 'safe', handler() {} });
const misfireAttempts = [
  () => mr.register({ id: 'del', label: '删除', accel: 'Delete', danger: 'irreversible' }),   // 单键危险
  () => mr.register({ id: 'redo', label: '重做', accel: 'F5', danger: 'destructive' }),      // 单键危险
  () => mr.trigger('Ctrl+Shift+Del'),                                                        // 未确认
  () => mr.trigger('Ctrl+Alt+Shift+D', { heldMs: 300 }),                                     // 按住不足
];
const measuredMisfireBlocked = misfireAttempts.filter((fn) => (fn().fired ?? fn().ok) === false).length;
const analyticMisfireBlocked = 4;
const misfireErr = errorPct(analyticMisfireBlocked, measuredMisfireBlocked);
console.log(`误触防护：解析期望拦截 ${analyticMisfireBlocked} 次，实测拦截 ${measuredMisfireBlocked} 次，误差 ${misfireErr.toFixed(1)}%`);
check('误触防护误差 ≤ 20%，且拦截时处理函数不调用', () => {
  assert.ok(misfireErr <= 20, `误差 ${misfireErr}%`);
  assert.equal(misfireCalls, 0);
});

report.conclusions.metrics = {
  conflictCheck: { analytic: analyticReject, measured: measuredReject, errorPct: conflictErr, limitPct: 20 },
  reservedList: { analytic: expectedReserved.length, measured: measuredBlocked, errorPct: reservedErr, limitPct: 20 },
  misTouchGuard: { analytic: analyticMisfireBlocked, measured: measuredMisfireBlocked, errorPct: misfireErr, limitPct: 20 },
};

// ── 汇总 ─────────────────────────────────────────────────────────────────────
report.checksPassed = passed;
report.checksFailed = failed;
report.failures = failures;
report.conclusions = {
  registryUniqueness: 'same canonical combo registered once; conflicts rejected with the occupying action named',
  systemReserved: { source: 'artifacts/reserved-hotkeys.json', platformSegmented: true, versionAware: true, backgroundLoad: true },
  rebindValidation: 'live validation; save button shares the same check; conflict message names the other action',
  misTouchGuard: { destructive: 'confirm', irreversible: 'hold 800ms', unsafeSingleKey: 'rejected' },
  platform: { darwin: 'Cmd', win32: 'Ctrl', linux: 'Ctrl', configSegmented: true },
  accessibility: 'menu/palette fallbacks; confirmation still enforced',
  scopeDecision: decision.recommendation,
  deterministicReplay: true,
};
await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`\n通过 ${passed} 项，失败 ${failed} 项。报告：${path.relative(here, reportPath)}`);
if (failed) process.exitCode = 1;
