#!/usr/bin/env node
// shortcut 策略层端到端演示与自检：
//   node shortcut/demo.mjs
//
// 对应反馈里的三件事 + 确定性要求：
//   1) 全局注册必须检查返回值：失败自动换确定性备选，全部失败则提示用户；
//   2) 应用内快捷键（保存 Ctrl+Shift+S）与全局快捷键是两套机制，分开注册/分发；
//   3) 全局快捷键数量上限：1% 相撞容忍度下按线性模型反解，与精确模型误差 ≤ 20%；
//   4) 系统保留组合（切输入法等）候选阶段直接排除，不发起注册、不重试；
//   5) 同一份已占用组合表重算两次，可用组合完全一致。
//
// 任何一项自检失败，进程以非零码退出；证据同时写入 artifacts/shortcut-policy-report.json。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COLLISION_TOLERANCE,
  enumerateCombinations,
  availableCombinations,
  maxGlobalShortcuts,
  maxGlobalShortcutsExact,
  budgetGlobalShortcuts,
  createTableBackend,
  createGlobalRegistrar,
  createShortcutManager,
} from './src/shortcut.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reportPath = path.join(here, '..', 'artifacts', 'shortcut-policy-report.json');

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
  tolerance: COLLISION_TOLERANCE,
  checksPassed: 0,
  checksFailed: 0,
  failures,
};

// ── 1) 数量上限：线性反解 + 两成误差核对 ───────────────────────────────────
section('1. 全局快捷键数量上限（容忍度 1%，线性模型反解）');

const riskGrid = [0.01, 0.005, 0.002, 0.001].map((p) => {
  const linear = maxGlobalShortcuts({ collisionProbability: p });
  const exact = maxGlobalShortcutsExact({ collisionProbability: p });
  const linearRaw = COLLISION_TOLERANCE / p;
  const exactRaw = Math.log1p(-COLLISION_TOLERANCE) / Math.log1p(-p);
  const errorPct = Math.abs(linearRaw - exactRaw) / exactRaw * 100;
  console.log(
    `  单键相撞概率 p=${String(p).padEnd(6)} → 上限 n_max=${String(linear).padStart(2)} `
    + `（精确模型 ${String(exact).padStart(2)}），线性/精确解析偏差 ${errorPct.toFixed(3)}%`,
  );
  return { p, limitLinear: linear, limitExact: exact, modelErrorPct: Number(errorPct.toFixed(4)) };
});
report.riskGrid = riskGrid;

check('线性反解手算值（p=0.002 → 5 个）', () => {
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.002 }), 5);
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.001 }), 10);
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.005 }), 2);
});
check('线性模型相对精确模型的误差不超过两成', () => {
  for (const row of riskGrid) assert.ok(row.modelErrorPct <= 20, `p=${row.p} 偏差 ${row.modelErrorPct}%`);
});

// 故事里的已占用表：Ctrl+Shift+S 是用户反馈的保存键（被别的软件占用），
// Ctrl+Alt+P 是打算注册的“显示/隐藏窗口”全局键（也被占用，用于演示兜底）。
const storyOccupied = ['Ctrl+Shift+S', 'Ctrl+Alt+P'];
const budget = budgetGlobalShortcuts({ occupied: storyOccupied });
console.log(`  占用表密度预算：候选宇宙 ${budget.candidateCount} 个，`
  + `表内占用 ${budget.occupiedInPool} 个，p=${budget.collisionProbability.toFixed(6)}`);
console.log(`  → 全局快捷键上限 = ${budget.limit}（精确模型 ${budget.limitExact}），`
  + `在上限处线性相撞风险 ${(budget.riskAtLimit * 100).toFixed(3)}% ≤ 1%`);
report.tableBudget = budget;

check('占用表预算：735 候选 / 2 占用 → 上限 3', () => {
  assert.equal(budget.candidateCount, enumerateCombinations().length);
  assert.equal(budget.occupiedInPool, 2);
  assert.equal(budget.limit, 3);
  assert.ok(budget.riskAtLimit <= COLLISION_TOLERANCE + 1e-12);
});

// ── 2) 确定性：同一份占用表重算两次 ─────────────────────────────────────────
section('2. 同一份已占用组合表重算两次');

const run1 = availableCombinations(storyOccupied);
const run2 = availableCombinations(storyOccupied);
const equivalent = availableCombinations(['ctrl+alt+p', 'Control+Shift+s']); // 乱序 + 别名/大小写
console.log(`  第一次得到可用组合 ${run1.length} 个；第二次 ${run2.length} 个`);
console.log(`  前 5 个：${run1.slice(0, 5).join(', ')}`);
console.log(`  两次结果完全一致：${JSON.stringify(run1) === JSON.stringify(run2)}`);
console.log(`  等价表（乱序/别名）结果一致：${JSON.stringify(run1) === JSON.stringify(equivalent)}`);
report.determinism = {
  availableCount: run1.length,
  twiceEqual: JSON.stringify(run1) === JSON.stringify(run2),
  equivalentTableEqual: JSON.stringify(run1) === JSON.stringify(equivalent),
  firstFive: run1.slice(0, 5),
};

check('重算两次 deepEqual', () => assert.deepEqual(run1, run2));
check('乱序/大小写/别名的等价表结果相同', () => assert.deepEqual(equivalent, run1));
check('占用项与系统保留项都不在可用列表', () => {
  for (const c of ['ctrl+shift+s', 'alt+ctrl+p', 'ctrl+space', 'meta+space', 'meta+l']) {
    assert.ok(!run1.includes(c), `${c} 不应可用`);
  }
  assert.ok(run1.includes('ctrl+a'));
});

// ── 3) 端到端故事：保存键归应用内，全局键走检查+兜底 ───────────────────────
section('3. 修复后的注册链路（模拟系统后端 + 用户提示回调）');

const userToasts = [];
const userDialogs = [];
const manager = createShortcutManager({
  occupied: storyOccupied,
  onNotice: (notice) => userToasts.push(notice.message),
  onPromptUser: (prompt) => userDialogs.push(prompt),
});

// 3a) 用户反馈的 Ctrl+Shift+S 是“保存”动作：它属于应用内快捷键，
//     窗口聚焦时由键盘事件分发，根本不经过全局注册，占用表与它无关。
let saveCount = 0;
const saveResult = manager.register({
  accel: 'Ctrl+Shift+S',
  handler: () => { saveCount += 1; },
  scope: 'app',
});
const keyEvent = { ctrlKey: true, shiftKey: true, key: 'S' }; // 浏览器里 Shift+字母的 key 是大写
const saveEvent = manager.handleKeyEvent(keyEvent);
console.log(`  保存键注册（app）：ok=${saveResult.ok} key=${saveResult.key}`);
console.log(`  模拟聚焦窗口按下 Ctrl+Shift+S：fired=${saveEvent.fired}，保存处理函数调用 ${saveCount} 次`);
check('Ctrl+Shift+S 作为应用内快捷键注册并触发（用户反馈的故障已消除）', () => {
  assert.equal(saveResult.ok, true);
  assert.equal(saveEvent.fired, true);
  assert.equal(saveCount, 1);
  assert.equal(manager.global.has('Ctrl+Shift+S'), false);
});

// 对照：旧写法把保存键拿去全局注册且不检查返回值——后端明确返回失败。
const rawBackend = createTableBackend({ occupied: storyOccupied });
const rawResult = rawBackend.register('ctrl+shift+s', () => {});
console.log(`  对照：直接调原生全局注册 Ctrl+Shift+S 的返回值 = ${JSON.stringify(rawResult)}`);
check('原生后端对被占用组合返回失败（旧代码正是漏检了它）', () => {
  assert.equal(rawResult.ok, false);
  assert.equal(rawResult.reason, 'occupied');
});

// 3b) 全局“显示/隐藏窗口” Ctrl+Alt+P 被占用：检查失败 → 确定性备选 → 成功 + 用户提示。
let toggleCount = 0;
const toggleResult = manager.register({
  accel: 'Ctrl+Alt+P',
  handler: () => { toggleCount += 1; },
  scope: 'global',
});
console.log(`  全局显示/隐藏 Ctrl+Alt+P：${JSON.stringify({
  ok: toggleResult.ok, rebound: toggleResult.rebound,
  requested: toggleResult.requested, key: toggleResult.key, tried: toggleResult.tried,
})}`);
console.log(`  用户可见提示：${userToasts[userToasts.length - 1]}`);
manager.global.trigger(toggleResult.key);
check('Ctrl+Alt+P 注册失败后自动改用确定性备选 alt+ctrl+shift+p', () => {
  assert.equal(toggleResult.ok, true);
  assert.equal(toggleResult.rebound, true);
  assert.equal(toggleResult.key, 'alt+ctrl+shift+p');
  assert.deepEqual(toggleResult.tried, ['alt+ctrl+p', 'alt+ctrl+shift+p']);
  assert.equal(toggleCount, 1);
});

// 3c) 第二个全局动作“快速记录” Ctrl+Alt+R 未被占用，首选直接成功。
let captureCount = 0;
const captureResult = manager.register({
  accel: 'Ctrl+Alt+R',
  handler: () => { captureCount += 1; },
  scope: 'global',
});
console.log(`  全局快速记录 Ctrl+Alt+R：ok=${captureResult.ok} key=${captureResult.key}`);
check('未占用的全局组合首选直接注册成功', () => {
  assert.equal(captureResult.ok, true);
  assert.equal(captureResult.key, 'alt+ctrl+r');
  assert.equal(captureResult.rebound, undefined);
});
check('当前全局快捷键数量 2 ≤ 上限 3', () => {
  assert.equal(manager.global.list().length, 2);
  assert.ok(manager.global.list().length <= budget.limit);
});

// 3d) 切输入法组合 Ctrl+Space 是系统保留：前置排除，后端调用次数不增加。
const callsBeforeReserved = manager.global.backend.calls.length;
const imeResult = manager.register({ accel: 'Ctrl+Space', handler: () => {}, scope: 'global' });
const callsAfterReserved = manager.global.backend.calls.length;
console.log(`  注册切输入法 Ctrl+Space：reason=${imeResult.reason}，后端调用增量=${callsAfterReserved - callsBeforeReserved}`);
console.log(`  用户可见提示：${userToasts[userToasts.length - 1]}`);
check('系统保留组合直接排除、零后端调用、不重试', () => {
  assert.equal(imeResult.ok, false);
  assert.equal(imeResult.reason, 'reserved');
  assert.deepEqual(imeResult.tried, []);
  assert.equal(callsAfterReserved - callsBeforeReserved, 0);
});

// 3e) 所有候选都失败 → 不假装成功，弹用户改键提示。
const promptReg = createGlobalRegistrar({
  backend: createTableBackend({ failAlways: ['Ctrl+Alt+X', 'Ctrl+Alt+Y'] }),
  fallbacks: ['Ctrl+Alt+Y'],
  onPromptUser: (p) => userDialogs.push(p),
});
const allFailResult = promptReg.register('Ctrl+Alt+X', () => {});
console.log(`  全部候选失败：reason=${allFailResult.reason}，已触发用户改键提示=${userDialogs.length > 0}`);
console.log(`  改键提示内容：${userDialogs[0]?.message ?? '(无)'}`);
check('全部候选失败时返回 unavailable 并回调提示用户', () => {
  assert.equal(allFailResult.ok, false);
  assert.equal(allFailResult.reason, 'unavailable');
  assert.equal(userDialogs.length, 1);
  assert.equal(userDialogs[0].type, 'rebind-needed');
});

// 3f) Electron 风格返回 boolean false 同样被检查。
let boolCalls = 0;
const boolReg = createGlobalRegistrar({
  backend: { register() { boolCalls += 1; return false; }, unregister() {} },
  fallbacks: ['Ctrl+Alt+Q'],
});
const boolResult = boolReg.register('Ctrl+Alt+W', () => {});
check('后端返回裸 false 时不会被当成注册成功', () => {
  assert.equal(boolResult.ok, false);
  assert.equal(boolResult.reason, 'unavailable');
  assert.equal(boolCalls, 2);
});

// 3g) 数量上限强制执行：p=0.005 → 上限 2，第 3 个全局动作被拒。
const cappedReg = createGlobalRegistrar({ collisionProbability: 0.005 });
cappedReg.register('Ctrl+A', () => {});
cappedReg.register('Ctrl+B', () => {});
const overLimit = cappedReg.register('Ctrl+C', () => {});
console.log(`  上限演示（p=0.005 → n_max=2）：第 3 个全局注册 reason=${overLimit.reason}`);
check('超过数量上限的新全局动作被拒绝并引导改用应用内', () => {
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.reason, 'global-limit');
  assert.match(overLimit.message, /应用内/);
});

report.story = {
  save: { result: saveResult, eventFired: saveEvent.fired, handlerCalls: saveCount },
  toggle: {
    ok: toggleResult.ok, rebound: toggleResult.rebound,
    requested: toggleResult.requested, key: toggleResult.key, tried: toggleResult.tried,
    handlerCalls: toggleCount, notice: userToasts[userToasts.length - 2] ?? null,
  },
  capture: { key: captureResult.key },
  imeReserved: { reason: imeResult.reason, backendCallsDelta: callsAfterReserved - callsBeforeReserved },
  allFail: { reason: allFailResult.reason, prompted: userDialogs.length > 0 },
  booleanFalseHandled: boolResult.reason === 'unavailable',
  limitEnforcement: overLimit.reason,
  userToastCount: userToasts.length,
  userDialogCount: userDialogs.length,
};
report.withinTwentyPercent = riskGrid.every((r) => r.modelErrorPct <= 20);
report.checksPassed = passed;
report.checksFailed = failed;

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`\n证据报告已写入：${path.relative(here, reportPath)}`);

console.log(`\n=== 结果：${passed} 项检查通过，${failed} 项失败 ===`);
if (failed > 0) {
  console.error('demo 自检存在失败项');
  process.exitCode = 1;
}
