import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAccelerator, canonical, toPlatform, platformCanonical, formatAccelerator,
  PLATFORM_STANDARD_MODIFIER,
  parseVersion, versionInRange, reservedFromConfig, loadReservedConfig, createReservedLoader, isReserved,
  confirmationFor, normalizeDanger, isSingleKey, scopeAllowedForDanger,
  alternativesFor,
  createShortcutRegistry, createRegistry,
  scopeMetrics, compareScopes,
} from '../src/shortcut.mjs';

const noConfirm = { confirmed: true, heldMs: 10000 };

// ── 1. 注册唯一性：同一组合只能出现一次，失败要指名占用者 ─────────────────────

test('事故复现：主题切换与清空草稿同键，后注册者被拒绝而不是静默覆盖', () => {
  const r = createShortcutRegistry();
  const a = r.register({ id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe', handler() {} });
  assert.equal(a.ok, true);
  const b = r.register({ id: 'draft.clear', label: '清空今日草稿', accel: 'Ctrl+Shift+D', danger: 'irreversible', handler() {} });
  assert.equal(b.ok, false);
  assert.equal(b.reason, 'conflict');
  assert.equal(b.conflictWith, 'theme.toggle');
  assert.equal(b.existing.label, '切换主题');
  assert.match(b.message, /切换主题/);
  // 原注册仍在，键位没有被偷走
  assert.equal(r.getByAccel('Ctrl+Shift+D').id, 'theme.toggle');
});

test('大小写、别名、修饰键顺序都视为同一组合', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'a', accel: 'Ctrl+Shift+D', danger: 'safe' });
  for (const same of ['ctrl+shift+d', 'Control+Shift+D', 'Shift+Ctrl+D', 'Cmd+Shift+D']) {
    // 注意：Cmd 与 Ctrl 是不同平台的同一角色，在 linux 上都会被映射成 ctrl
    assert.equal(r.register({ id: `x-${same}`, accel: same, danger: 'safe' }).reason, 'conflict', same);
  }
});

test('被拒绝的注册不产生可见快捷键提示（界面不会显示两条同键提示）', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe' });
  r.register({ id: 'draft.clear', label: '清空草稿', accel: 'Ctrl+Shift+D', danger: 'safe' });
  assert.deepEqual(r.visibleAccelerators().map((x) => x.id), ['theme.toggle']);
});

test('重复 id 被拒绝', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'a', accel: 'Ctrl+A', danger: 'safe' });
  assert.equal(r.register({ id: 'a', accel: 'Ctrl+B', danger: 'safe' }).reason, 'duplicate-id');
});

// ── 2. 系统保留清单：按平台/版本筛选、后台加载、加载前不抢键 ─────────────────────

test('保留清单按平台分段：linux 的条目不会出现在 darwin', () => {
  const config = {
    common: ['Ctrl+Alt+Delete'],
    platforms: {
      linux: ['Ctrl+Alt+T'],
      win32: ['Win+L'],
      darwin: ['Cmd+Space'],
    },
  };
  assert.deepEqual(
    reservedFromConfig(config, { platform: 'linux' }).map((e) => e.combo),
    ['Ctrl+Alt+Delete', 'Ctrl+Alt+T'],
  );
  assert.deepEqual(
    reservedFromConfig(config, { platform: 'darwin' }).map((e) => e.combo),
    ['Ctrl+Alt+Delete', 'Cmd+Space'],
  );
  assert.deepEqual(reservedFromConfig(config, { platform: 'win32' }).map((e) => e.combo), ['Ctrl+Alt+Delete', 'Win+L']);
});

test('保留条目带版本范围：按系统版本筛选，未知版本保守纳入', () => {
  const entries = [
    { combo: 'Ctrl+Space', since: '11.0' },
    { combo: 'Ctrl+Alt+F', until: '9.9' },
  ];
  assert.deepEqual(reservedFromConfig(entries, { platform: 'linux', osVersion: '12.1' }).map((e) => e.combo), ['Ctrl+Space']);
  assert.deepEqual(reservedFromConfig(entries, { platform: 'linux', osVersion: '8.0' }).map((e) => e.combo), ['Ctrl+Alt+F']);
  // 版本解析不了时 fail closed：两条都保留
  assert.equal(reservedFromConfig(entries, { platform: 'linux', osVersion: 'unknown' }).length, 2);
  assert.equal(versionInRange('12', { since: '11' }), true);
  assert.equal(versionInRange('10', { since: '11' }), false);
  assert.deepEqual(parseVersion('12.1.3'), [12, 1, 3]);
  assert.equal(parseVersion('x'), null);
});

test('系统保留的组合被拒绝，提示里带保留原因', () => {
  const r = createShortcutRegistry({ reserved: reservedFromConfig({ common: [{ combo: 'Ctrl+Space', note: '输入法切换' }] }) });
  const res = r.register({ id: 'a', accel: 'Ctrl+Space', danger: 'safe' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'system-reserved');
  assert.equal(res.reservedBy, '输入法切换');
  // 不占用的同主键组合仍可注册
  assert.equal(r.register({ id: 'b', accel: 'Ctrl+Alt+Space', danger: 'safe' }).ok, true);
});

test('后台加载：start 立即返回 loading，未就绪时注册被暂缓', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const loader = createReservedLoader({
    platform: 'linux',
    readFile: async () => { await gate; return JSON.stringify({ common: ['Ctrl+Space'] }); },
  });
  loader.start();
  assert.equal(loader.status, 'loading');
  const r = createShortcutRegistry({ reserved: loader });
  assert.equal(r.register({ id: 'a', accel: 'Ctrl+Space', danger: 'safe' }).reason, 'reserved-pending');
  release();
  await loader.ready();
  assert.equal(loader.status, 'ready');
  assert.equal(r.register({ id: 'a', accel: 'Ctrl+Space', danger: 'safe' }).reason, 'system-reserved');
  assert.equal(r.register({ id: 'b', accel: 'Ctrl+K', danger: 'safe' }).ok, true);
});

test('清单文件不可读时降级继续，并带 warning，而不是让整个应用注册停摆', async () => {
  const loader = createReservedLoader({ readFile: async () => { throw new Error('ENOENT'); } });
  loader.start();
  await loader.ready();
  assert.equal(loader.status, 'failed');
  const r = createShortcutRegistry({ reserved: loader });
  const res = r.register({ id: 'a', accel: 'Ctrl+K', danger: 'safe' });
  assert.equal(res.ok, true);
  assert.equal(res.warning, 'reserved-list-unavailable');
  assert.equal(r.degraded, true);
});

test('loadReservedConfig 解析文件并按平台返回条目', async () => {
  const out = await loadReservedConfig('/nope', {
    platform: 'win32',
    readFile: async () => JSON.stringify({ common: ['Ctrl+Alt+Del'], platforms: { win32: [{ combo: 'Win+L', note: '锁屏' }] } }),
  });
  assert.equal(out.ok, true);
  assert.deepEqual(out.entries.map((e) => e.combo), ['Ctrl+Alt+Del', 'Win+L']);
  assert.equal(out.entries[1].note, '锁屏');
  const bad = await loadReservedConfig('/nope', { readFile: async () => 'not json' });
  assert.equal(bad.ok, false);
});

// ── 3. 用户改键：实时校验、指名冲突、保存按钮与校验同源 ───────────────────────

test('改键冲突当场指认对方功能，而不是只说“冲突”', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe' });
  r.register({ id: 'save', label: '保存文档', accel: 'Ctrl+S', danger: 'safe' });
  const v = r.validateRebind('save', 'Ctrl+Shift+D');
  assert.equal(v.ok, false);
  assert.equal(v.conflictWith, 'theme.toggle');
  assert.match(v.message, /切换主题/);
  assert.match(v.message, /Ctrl\+Shift\+D/);
});

test('保存按钮可点状态与实时校验同源：冲突时不可保存', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'theme.toggle', accel: 'Ctrl+Shift+D', danger: 'safe' });
  r.register({ id: 'save', accel: 'Ctrl+S', danger: 'safe' });
  assert.equal(r.canSaveRebind('save', 'Ctrl+Shift+D'), false);
  assert.equal(r.canSaveRebind('save', 'Ctrl+Alt+S'), true);
});

test('改键冲突时 rebind 保留旧键，注册表不被破坏', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'theme.toggle', accel: 'Ctrl+Shift+D', danger: 'safe' });
  r.register({ id: 'save', accel: 'Ctrl+S', danger: 'safe' });
  const res = r.rebind('save', 'Ctrl+Shift+D');
  assert.equal(res.ok, false);
  assert.equal(r.get('save').key, platformCanonical('Ctrl+S'));
  assert.equal(r.getByAccel('Ctrl+S').id, 'save');
});

test('改成系统保留组合被拦下', () => {
  const r = createShortcutRegistry({ reserved: [{ combo: 'Ctrl+Space' }] });
  r.register({ id: 'save', accel: 'Ctrl+S', danger: 'safe' });
  assert.equal(r.validateRebind('save', 'Ctrl+Space').reason, 'system-reserved');
});

test('合法改键生效，并释放旧键供他用', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'save', accel: 'Ctrl+S', danger: 'safe' });
  assert.equal(r.rebind('save', 'Ctrl+Alt+S').ok, true);
  assert.equal(r.getByAccel('Ctrl+S'), null);
  assert.equal(r.register({ id: 'save-as', accel: 'Ctrl+S', danger: 'safe' }).ok, true);
});

test('改成自身的当前键是 no-op，不算冲突', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'save', accel: 'Ctrl+S', danger: 'safe' });
  assert.equal(r.validateRebind('save', 'ctrl+s').ok, true);
  assert.equal(r.validateRebind('save', 'ctrl+s').unchanged, true);
});

// ── 4. 误触防护：破坏性决定确认形态，单键不许绑危险操作 ──────────────────────

test('确认形态由破坏性定出', () => {
  assert.deepEqual(confirmationFor('safe'), { kind: 'none' });
  assert.equal(confirmationFor('destructive').kind, 'confirm');
  assert.deepEqual(confirmationFor('irreversible', { holdMs: 600 }), { kind: 'hold', holdMs: 600 });
  assert.equal(confirmationFor('unknown').kind, 'hold'); // 未知按最坏
  assert.equal(normalizeDanger('destructive'), 'destructive');
});

test('删除类不可撤销操作不绑单键组合', () => {
  const r = createShortcutRegistry();
  assert.equal(r.register({ id: 'del', accel: 'Delete', danger: 'irreversible' }).reason, 'unsafe-single-key');
  assert.equal(r.register({ id: 'redo', accel: 'F5', danger: 'destructive' }).reason, 'unsafe-single-key');
  assert.equal(r.register({ id: 'help', accel: 'F1', danger: 'safe' }).ok, true);
  assert.equal(isSingleKey('Delete'), true);
  assert.equal(isSingleKey('Ctrl+Delete'), false);
});

test('不可撤销动作按住时间不够不触发，够了才触发', () => {
  let calls = 0;
  const r = createShortcutRegistry();
  r.register({ id: 'draft.clear', accel: 'Ctrl+Shift+D', danger: 'irreversible', handler() { calls++; } });
  assert.equal(r.trigger('Ctrl+Shift+D', { heldMs: 100 }).reason, 'needs-hold');
  assert.equal(r.trigger('Ctrl+Shift+D', { heldMs: 100 }).requiredMs, 800);
  assert.equal(calls, 0);
  assert.equal(r.trigger('Ctrl+Shift+D', { heldMs: 900 }).fired, true);
  assert.equal(calls, 1);
});

test('可撤销的删除要二次确认', () => {
  let calls = 0;
  const r = createShortcutRegistry();
  r.register({ id: 'block.delete', accel: 'Ctrl+Shift+Del', danger: 'destructive', handler() { calls++; } });
  assert.equal(r.trigger('Ctrl+Shift+Del').reason, 'needs-confirmation');
  assert.equal(r.trigger('Ctrl+Shift+Del', { confirmed: true }).fired, true);
  assert.equal(calls, 1);
});

test('事故重演：误按 Ctrl+Shift+D 只换主题，不会清空草稿', () => {
  let themes = 0; let clears = 0;
  const r = createShortcutRegistry();
  r.register({ id: 'theme.toggle', accel: 'Ctrl+Shift+D', danger: 'safe', handler() { themes++; } });
  // 清空草稿把它原有的同键当成默认值，但注册被拒；改用带确认的按住
  assert.equal(r.register({ id: 'draft.clear', accel: 'Ctrl+Shift+D', danger: 'irreversible', handler() { clears++; } }).ok, false);
  r.register({ id: 'draft.clear', accel: 'Ctrl+Alt+Shift+D', danger: 'irreversible', handler() { clears++; } });
  r.trigger('Ctrl+Shift+D'); // 用户只按这一下
  assert.equal(themes, 1);
  assert.equal(clears, 0);
});

test('危险动作不能注册为全局快捷键', () => {
  const r = createShortcutRegistry();
  assert.equal(r.register({ id: 'x', accel: 'Ctrl+Alt+X', danger: 'irreversible', scope: 'global' }).reason, 'dangerous-global');
  assert.equal(scopeAllowedForDanger('safe', 'global'), true);
  assert.equal(scopeAllowedForDanger('destructive', 'global'), false);
});

// ── 5. 平台差异：同一组合在不同平台显示不同、配置分段 ─────────────────────────

test('同一 canonical 组合在三平台显示各不相同', () => {
  assert.equal(formatAccelerator('Ctrl+Shift+S', 'darwin'), 'Cmd+Shift+S');
  assert.equal(formatAccelerator('Ctrl+Shift+S', 'win32'), 'Ctrl+Shift+S');
  assert.equal(formatAccelerator('Ctrl+Shift+S', 'linux'), 'Ctrl+Shift+S');
  assert.equal(formatAccelerator('Cmd+Alt+K', 'linux'), 'Ctrl+Alt+K');
  assert.equal(PLATFORM_STANDARD_MODIFIER.darwin.primary, 'meta');
});

test('同一配置对象在三个平台得到各自的注册键', () => {
  const key = (p) => platformCanonical('Ctrl+Shift+D', p);
  assert.equal(key('darwin'), 'meta+shift+d');
  assert.equal(key('win32'), 'ctrl+shift+d');
  assert.equal(key('linux'), 'ctrl+shift+d');
});

// ── 6. 无障碍：读屏占键时仍有替代入口 ────────────────────────────────────────

test('每个动作都有可搜索命令面板入口；有菜单路径时优先菜单', () => {
  const r = createShortcutRegistry();
  r.register({ id: 'theme.toggle', label: '切换主题', accel: 'Ctrl+Shift+D', danger: 'safe', menuPath: '视图/主题' });
  const alts = r.alternativesFor('theme.toggle');
  assert.deepEqual(alts.map((x) => x.kind), ['menu', 'palette']);
  assert.equal(alts[1].title, '切换主题');
  assert.deepEqual(alternativesFor({ id: 'a', label: 'A' }).map((x) => x.kind), ['palette']);
});

test('替代入口触发同一动作，确认形态照旧生效', () => {
  let cleared = 0;
  const r = createShortcutRegistry();
  r.register({ id: 'draft.clear', label: '清空草稿', accel: 'Ctrl+Alt+Shift+D', danger: 'irreversible', handler() { cleared++; } });
  assert.equal(r.invoke('draft.clear').reason, 'needs-hold');
  assert.equal(r.invoke('draft.clear', { heldMs: 900, via: 'palette' }).fired, true);
  assert.equal(cleared, 1);
  assert.equal(r.invoke('draft.clear', { heldMs: 900, via: 'palette' }).via, 'palette');
});

test('读屏占键不影响替代入口：改键到保留组合被拦，菜单仍可触发', () => {
  const r = createShortcutRegistry({ reserved: [{ combo: 'Ctrl+Space' }] });
  r.register({ id: 'theme.toggle', accel: 'Ctrl+Shift+D', danger: 'safe', menuPath: '视图/主题' });
  assert.equal(r.validateRebind('theme.toggle', 'Ctrl+Space').reason, 'system-reserved');
  assert.equal(r.invoke('theme.toggle', { via: 'menu' }).fired, true);
});

// ── 7. 全局 vs 应用内：可用性与冲突面两指标，按预算挑一条 ─────────────────────

test('应用内可用性 = 聚焦比例；冲突面不含其它应用占用', () => {
  const m = scopeMetrics([{ id: 'a', accel: 'Ctrl+S', danger: 'safe' }], { scope: 'app', focusFraction: 0.75 });
  assert.equal(m.availability, 0.75);
  assert.equal(m.conflictSurface, 0);
});

test('全局提高可用性，但撞上占用与保留时冲突面更高', () => {
  const actions = [
    { id: 'a', accel: 'Ctrl+S', danger: 'safe' },
    { id: 'b', accel: 'Ctrl+Alt+W', danger: 'safe' },
    { id: 'c', accel: 'Ctrl+Alt+T', danger: 'safe' },
  ];
  const reserved = ['Ctrl+Alt+T'];
  const m = scopeMetrics(actions, { scope: 'global', reserved, occupied: ['Ctrl+S'] });
  assert.equal(m.availability, 1);
  assert.equal(m.conflictSurface, 2); // 一个系统保留 + 一个其它应用占用
  assert.deepEqual(m.reservedHits, ['c']);
  assert.deepEqual(m.occupiedHits, ['a']);
});

test('全局冲突面在预算内且可用性提升够大才选全局，否则选应用内', () => {
  const safe = [{ id: 'a', accel: 'Ctrl+Alt+W', danger: 'safe' }];
  const ok = compareScopes(safe, { maxConflictRate: 0.1, minAvailabilityGain: 0.2 });
  assert.equal(ok.recommendation, 'global');
  // 复杂组合撞保留，或被抑制后可用性仍不高 → 应用内
  const risky = compareScopes([...safe, { id: 'b', accel: 'Ctrl+Space', danger: 'safe' }], { reserved: ['Ctrl+Space'], maxConflictRate: 0.0005 });
  assert.equal(risky.recommendation, 'app');
  // 选出来的指标可复现
  assert.equal(ok.options.global.fingerprint, compareScopes(safe, { maxConflictRate: 0.1, minAvailabilityGain: 0.2 }).options.global.fingerprint);
});

test('全局作用域下危险动作算半可用（被强制收回到应用内）', () => {
  const m = scopeMetrics([
    { id: 'a', accel: 'Ctrl+Alt+S', danger: 'safe' },
    { id: 'b', accel: 'Ctrl+Alt+D', danger: 'irreversible' },
  ], { scope: 'global', focusFraction: 0.5 });
  // safe 全额 1，危险动作只算焦点内的 0.5
  assert.equal(m.availability, (1 + 0.5) / 2);
});

// ── 8. 确定性重放：同一串按键重放两次给同样的动作 ─────────────────────────────

test('同一串按键重放两次，响应完全一致', () => {
  const r = createShortcutRegistry({ reserved: ['Ctrl+Space'] });
  r.register({ id: 'theme.toggle', accel: 'Ctrl+Shift+D', danger: 'safe' });
  r.register({ id: 'draft.clear', accel: 'Ctrl+Alt+Shift+D', danger: 'irreversible' });
  const seq = [
    { accel: 'Ctrl+Shift+D' },
    { accel: 'Ctrl+Alt+Shift+D', heldMs: 100 },
    { accel: 'Ctrl+Alt+Shift+D', heldMs: 900 },
    { accel: 'Ctrl+Space' },
  ];
  const a = r.replay(seq);
  const b = r.replay(seq);
  assert.deepEqual(a, b);
  assert.deepEqual(a.map((x) => x.fired), [true, false, true, false]);
  assert.deepEqual(a.map((x) => x.reason ?? 'ok'), ['ok', 'needs-hold', 'ok', 'unbound']);
});

test('确定性：同一份注册表构造两次，重放结果一致', () => {
  const build = () => {
    const r = createShortcutRegistry();
    r.register({ id: 'save', accel: 'Ctrl+S', danger: 'safe' });
    return r;
  };
  const seq = [{ accel: 'Ctrl+S' }, { accel: 'Ctrl+K' }];
  assert.deepEqual(build().replay(seq), build().replay(seq));
});
