
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonical,
  enumerateCombinations,
  availableCombinations,
  rankFallbacks,
  pickFallback,
  isReserved,
  DEFAULT_RESERVED_ACCELERATORS,
  COLLISION_TOLERANCE,
  maxGlobalShortcuts,
  maxGlobalShortcutsExact,
  collisionRiskLinear,
  collisionRiskExact,
  budgetGlobalShortcuts,
  createTableBackend,
  createGlobalRegistrar,
  createShortcutManager,
  keyEventToAccelerator,
} from '../src/shortcut.mjs';

// ── 数量上限：1% 容忍度下的线性反解 ──────────────────────────────────────────

test('线性反解：手算用例', () => {
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.01 }), 1);
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.005 }), 2);
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.002 }), 5);
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0.001 }), 10);
});

test('容忍度可配置且默认 1%', () => {
  assert.equal(COLLISION_TOLERANCE, 0.01);
  assert.equal(maxGlobalShortcuts({ tolerance: 0.05, collisionProbability: 0.01 }), 5);
});

test('无占用时上限为 Infinity', () => {
  assert.equal(maxGlobalShortcuts({ collisionProbability: 0 }), Number.POSITIVE_INFINITY);
});

test('非法参数抛错而不是悄悄给数', () => {
  assert.throws(() => maxGlobalShortcuts({ collisionProbability: 1.5 }), /\[0, 1\]/);
  assert.throws(() => maxGlobalShortcuts({ tolerance: 0 }), /\(0, 1\)/);
  assert.throws(() => maxGlobalShortcuts({}), /collisionProbability/);
});

test('占用表密度推算：735 候选、2 占用 → 上限 3', () => {
  const budget = budgetGlobalShortcuts({ occupied: ['Ctrl+Shift+S', 'Ctrl+Alt+P'] });
  assert.equal(budget.candidateCount, 735);
  assert.equal(budget.occupiedInPool, 2);
  assert.ok(Math.abs(budget.collisionProbability - 2 / 735) < 1e-12);
  assert.equal(budget.limit, 3);
  assert.equal(budget.limitExact, 3);
  // 在上限处的线性风险不超过 1% 容忍度
  assert.ok(budget.riskAtLimit <= COLLISION_TOLERANCE + 1e-12);
});

test('线性反解与精确模型的上限偏差不超过两成', () => {
  for (const p of [0.01, 0.005, 0.004, 0.0027210884, 0.002, 0.001, 0.0005]) {
    const lin = maxGlobalShortcuts({ collisionProbability: p });
    const exact = maxGlobalShortcutsExact({ collisionProbability: p });
    // 未取整的解析值之间的相对误差
    const linRaw = COLLISION_TOLERANCE / p;
    const exactRaw = Math.log1p(-COLLISION_TOLERANCE) / Math.log1p(-p);
    const errPct = Math.abs(linRaw - exactRaw) / exactRaw * 100;
    assert.ok(errPct <= 20, `p=${p} 解析误差 ${errPct}% 超过两成`);
    // 取整后的计数在数量较大时也落在 ±20% 内；小计数允许相同或差 1
    if (Math.max(lin, exact) >= 5) {
      assert.ok(Math.abs(lin - exact) <= Math.ceil(0.2 * Math.max(lin, exact)));
    }
    // 风险函数单调且精确/线性一致量级
    assert.ok(collisionRiskLinear(lin, p) <= COLLISION_TOLERANCE + 1e-9);
    assert.ok(Math.abs(collisionRiskExact(lin, p) - collisionRiskLinear(lin, p)) < 0.001);
  }
});

// ── 确定性：同一份占用表重算两次得到同样的可用组合 ──────────────────────────

test('可用组合列表两次重算深度一致', () => {
  const occupied = ['ctrl+shift+s', 'ctrl+alt+p', 'ctrl+alt+t'];
  const first = availableCombinations(occupied);
  const second = availableCombinations(occupied);
  assert.deepEqual(first, second);
  assert.ok(first.length > 0);
});

test('等价占用表（乱序、大小写、别名）给出同一结果', () => {
  const a = availableCombinations(['Ctrl+Shift+S', 'Ctrl+Alt+P']);
  const b = availableCombinations(['ctrl+alt+p', 'Control+Shift+s']);
  assert.deepEqual(a, b);
});

test('可用组合排除占用项与系统保留项且有序', () => {
  const list = availableCombinations(['ctrl+shift+s', 'ctrl+alt+p']);
  assert.ok(list.includes('ctrl+a'));
  assert.ok(!list.includes('ctrl+shift+s'));
  assert.ok(!list.includes('ctrl+alt+p'));
  for (const r of DEFAULT_RESERVED_ACCELERATORS) {
    const c = canonical(r);
    if (enumerateCombinations().includes(c)) assert.ok(!list.includes(c), `保留组合 ${c} 不应出现在可用列表`);
  }
  const sorted = [...list].sort();
  assert.deepEqual(list, sorted);
  // 735 个宇宙组合 - 2 占用 - 6 个在宇宙内的保留项（ctrl+alt+delete 主键不在池内）
  assert.equal(list.length, 727);
});

test('兜底排序确定且优先同主键、少删修饰键', () => {
  const pool = availableCombinations(['ctrl+alt+p']);
  assert.equal(pickFallback('Ctrl+Alt+P', pool), 'alt+ctrl+shift+p');
  const again = rankFallbacks('Ctrl+Alt+P', pool);
  assert.deepEqual(rankFallbacks('Ctrl+Alt+P', pool), again);
  // 保留原修饰键的扩展（加 shift）排在丢掉 ctrl 的 ctrl+p 之前
  const ranked = rankFallbacks('Ctrl+Shift+S', availableCombinations(['ctrl+shift+s']));
  assert.equal(ranked[0], 'alt+ctrl+shift+s');
  assert.ok(ranked.indexOf('alt+ctrl+shift+s') < ranked.indexOf('ctrl+s'));
});

// ── 系统保留组合：直接排除，不反复尝试 ────────────────────────────────────────

test('保留组合识别（含切输入法）', () => {
  assert.equal(isReserved('Ctrl+Space'), true);
  assert.equal(isReserved('Super+Space'), true); // canonical → meta+space
  assert.equal(isReserved('Ctrl+Alt+Delete'), true);
  assert.equal(isReserved('Win+L'), true);
  assert.equal(isReserved('Ctrl+A'), false);
  assert.equal(isReserved(''), false);
});

test('注册保留组合：失败原因 reserved 且不调用后端', () => {
  const backend = createTableBackend({ occupied: [] });
  const reg = createGlobalRegistrar({ backend });
  const before = backend.calls.length;
  const result = reg.register('Ctrl+Space', () => {});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'reserved');
  assert.equal(result.reserved, true);
  assert.deepEqual(result.tried, []);
  assert.equal(backend.calls.length, before); // 一次原生注册都没发
  assert.equal(backend.calls.includes('ctrl+space'), false);
  assert.ok(reg.noticesList().some((n) => n.type === 'reserved-excluded'));
  assert.ok(reg.excludedList().some((e) => e.key === 'ctrl+space' && e.reason === 'reserved'));
});

test('后端告知的保留组合会被学习，后续不再尝试', () => {
  const calls = [];
  const backend = {
    register(key) {
      calls.push(key);
      return key === 'ctrl+q' ? { ok: false, reason: 'reserved' } : { ok: true };
    },
    unregister() {},
  };
  const reg = createGlobalRegistrar({ backend, fallbackLimit: 0 });
  // fallbackLimit 0 时只试首选；首选被后端判为 reserved
  const r1 = reg.register('Ctrl+Q', () => {});
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'reserved');
  const callsAfterFirst = calls.length;
  const r2 = reg.register('Ctrl+Q', () => {});
  assert.equal(r2.reason, 'reserved');
  assert.equal(calls.length, callsAfterFirst); // 第二次直接前置排除，无后端调用
});

// ── 注册返回值检查与失败兜底 ─────────────────────────────────────────────────

test('首选被占用：检查失败返回值后自动换确定性备选并回报', () => {
  const backend = createTableBackend({ occupied: ['Ctrl+Alt+P'] });
  const messages = [];
  const reg = createGlobalRegistrar({
    backend,
    occupied: ['Ctrl+Alt+P'],
    onNotice: (n) => messages.push(n),
  });
  let fired = 0;
  const result = reg.register('Ctrl+Alt+P', () => { fired += 1; });
  assert.equal(result.ok, true);
  assert.equal(result.rebound, true);
  assert.equal(result.requested, 'alt+ctrl+p');
  assert.equal(result.key, 'alt+ctrl+shift+p');
  assert.deepEqual(result.tried, ['alt+ctrl+p', 'alt+ctrl+shift+p']);
  assert.equal(backend.calls[0], 'alt+ctrl+p'); // 首选确实发起了注册并检查了结果
  assert.ok(messages.some((m) => m.type === 'rebound' && /已自动改用/.test(m.message)));
  assert.deepEqual(reg.list(), ['alt+ctrl+shift+p']);
  reg.trigger('Alt+Ctrl+Shift+P');
  assert.equal(fired, 1);
});

test('Electron 风格布尔 false 返回也被当作失败并继续兜底', () => {
  let calls = 0;
  const backend = { register() { calls += 1; return false; }, unregister() {} };
  const reg = createGlobalRegistrar({ backend, fallbacks: ['Ctrl+Alt+Q'] });
  const result = reg.register('Ctrl+Alt+W', () => {});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unavailable');
  assert.deepEqual(result.tried, ['alt+ctrl+w', 'alt+ctrl+q']);
  assert.equal(calls, 2); // 两个候选都检查了返回值，没有默认成功
});

test('所有候选失败：返回 unavailable 并回调提示用户', () => {
  const prompts = [];
  const backend = createTableBackend({ failAlways: ['Ctrl+Alt+X', 'Ctrl+Alt+Y'] });
  const reg = createGlobalRegistrar({
    backend,
    fallbacks: ['Ctrl+Alt+Y'],
    onPromptUser: (p) => prompts.push(p),
  });
  const result = reg.register('Ctrl+Alt+X', () => {});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unavailable');
  assert.equal(result.lastFailure, 'native-error');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].type, 'rebind-needed');
  assert.deepEqual(prompts[0].tried, ['alt+ctrl+x', 'alt+ctrl+y']);
});

test('后端抛异常被捕获并按失败处理，不炸掉注册流程', () => {
  const backend = { register() { throw new Error('native crash'); }, unregister() {} };
  const reg = createGlobalRegistrar({ backend, fallbacks: [] });
  const result = reg.register('Ctrl+Z', () => {});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unavailable');
  assert.equal(result.lastFailure, 'backend-threw');
});

test('非法组合与非函数处理器被拒', () => {
  const reg = createGlobalRegistrar();
  assert.equal(reg.register('', () => {}).reason, 'invalid');
  assert.equal(reg.register('Ctrl+A+B', () => {}).reason, 'invalid');
  assert.equal(reg.register('Ctrl+A', null).reason, 'no-handler');
});

test('同一全局组合重复注册报 conflict', () => {
  const reg = createGlobalRegistrar();
  assert.equal(reg.register('Ctrl+A', () => {}).ok, true);
  const second = reg.register('ctrl+a', () => {});
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'conflict');
});

test('注销后不再触发且后端同步注销', () => {
  const backend = createTableBackend();
  const reg = createGlobalRegistrar({ backend });
  let n = 0;
  reg.register('Ctrl+D', () => { n += 1; });
  assert.equal(reg.unregister('ctrl+d'), true);
  assert.equal(reg.trigger('Ctrl+D').fired, false);
  assert.equal(backend.isRegistered('Ctrl+D'), false);
  assert.equal(reg.unregister('Ctrl+D'), false);
});

test('超过数量上限的新全局动作被拒绝并给出引导', () => {
  const reg = createGlobalRegistrar({ collisionProbability: 0.005 }); // 上限 2
  assert.equal(reg.limit, 2);
  assert.equal(reg.register('Ctrl+A', () => {}).ok, true);
  assert.equal(reg.register('Ctrl+B', () => {}).ok, true);
  const third = reg.register('Ctrl+C', () => {});
  assert.equal(third.ok, false);
  assert.equal(third.reason, 'global-limit');
  assert.equal(third.limit, 2);
  assert.match(third.message, /应用内/);
  // 已注册的不受影响
  assert.equal(reg.trigger('Ctrl+B').fired, true);
});

// ── 应用内 / 全局 两套机制的划分 ─────────────────────────────────────────────

test('管理器：保存键走应用内，即使它在全局占用表里也能在聚焦时触发', () => {
  const manager = createShortcutManager({ occupied: ['Ctrl+Shift+S'] });
  let saved = 0;
  const reg = manager.register({ accel: 'Ctrl+Shift+S', handler: () => { saved += 1; }, scope: 'app' });
  assert.equal(reg.ok, true);
  assert.equal(reg.scope, 'app');
  // 模拟窗口聚焦时收到的键盘事件（浏览器 event.key 对 Shift+字母给大写）
  const eventResult = manager.handleKeyEvent({ ctrlKey: true, shiftKey: true, key: 'S' });
  assert.equal(eventResult.fired, true);
  assert.equal(saved, 1);
  // 应用内注册表独立于全局占用表：全局注册器里并没有这个键
  assert.equal(manager.global.has('Ctrl+Shift+S'), false);
  assert.deepEqual(manager.list('app'), ['ctrl+shift+s']);
});

test('keyEventToAccelerator 处理空格与修饰键', () => {
  assert.equal(keyEventToAccelerator({ ctrlKey: true, key: ' ' }), 'ctrl+space');
  assert.equal(keyEventToAccelerator({ altKey: true, metaKey: true, key: 'K' }), 'alt+meta+k');
  assert.equal(keyEventToAccelerator(null), null);
  assert.equal(keyEventToAccelerator({ key: '' }), null);
});

test('管理器：scope=global 路由到全局注册器并走检查/兜底', () => {
  const manager = createShortcutManager({ occupied: ['Ctrl+Alt+P'] });
  const result = manager.register({ accel: 'Ctrl+Alt+P', handler: () => {}, scope: 'global' });
  assert.equal(result.ok, true);
  assert.equal(result.scope, 'global');
  assert.equal(result.key, 'alt+ctrl+shift+p');
  assert.deepEqual(manager.list('global'), ['alt+ctrl+shift+p']);
  assert.equal(manager.trigger('Alt+Ctrl+Shift+P', { scope: 'global' }).fired, true);
});

test('管理器：非法 scope 被拒；默认 scope 是 app', () => {
  const manager = createShortcutManager();
  assert.equal(manager.register({ accel: 'Ctrl+A', handler: () => {} }).scope, 'app');
  const bad = manager.register({ accel: 'Ctrl+A', handler: () => {}, scope: 'system' });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'invalid-scope');
});

test('两套机制同名组合互不干扰', () => {
  const manager = createShortcutManager();
  let appN = 0;
  let globalN = 0;
  manager.register({ accel: 'Ctrl+K', handler: () => { appN += 1; }, scope: 'app' });
  manager.register({ accel: 'Ctrl+K', handler: () => { globalN += 1; }, scope: 'global' });
  assert.equal(manager.handleKeyEvent({ ctrlKey: true, key: 'k' }).fired, true);
  assert.equal(appN, 1);
  assert.equal(globalN, 0); // 键盘事件只分发应用内链路
  assert.equal(manager.trigger('Ctrl+K', { scope: 'global' }).fired, true);
  assert.equal(globalN, 1);
  assert.equal(appN, 1);
});

test('canonical 对新策略层输入依然归一（回归基线行为）', () => {
  assert.equal(canonical('CTRL+a'), canonical('ctrl+A'));
  assert.equal(canonical('Shift+Ctrl+B'), canonical('Ctrl+Shift+B'));
});
