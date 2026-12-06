// 快捷键模块：组合键解析与平台映射、注册表唯一性校验、系统保留清单
// （版本感知、启动后台加载）、用户改键的实时校验、危险操作的激活防护、
// 按平台分段的配置、无障碍替代入口，以及全局/应用内两种作用域的取舍。
//
// 事故链条：Ctrl+Shift+D 同时被「切换主题」和「清空今日草稿」注册。
// 后注册者静默覆盖先注册者，界面上两条快捷键提示都还在；用户按下去
// 以为是换主题，实际清空了当天草稿。本模块把「同一组合键在注册表里
// 只能出现一次」变成注册前置条件，并补上系统保留、改键校验和误触防护。

import { readFile as fsReadFile } from 'node:fs/promises';

// ── 组合键解析与平台映射 ────────────────────────────────────────────────────

const MOD_ALIAS = {
  ctrl: 'ctrl', control: 'ctrl',
  cmd: 'meta', command: 'meta', meta: 'meta', super: 'meta', win: 'meta', windows: 'meta',
  alt: 'alt', option: 'alt',
  shift: 'shift',
};

export function parseAccelerator(accel) {
  const parts = String(accel ?? '').split('+').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return null;
  const mods = new Set();
  let key = null;
  for (const p of parts) {
    if (MOD_ALIAS[p]) mods.add(MOD_ALIAS[p]);
    else if (key === null) key = p;
    else return null; // 多个主键非法
  }
  if (!key) return null;
  return { mods: [...mods].sort(), key };
}

export function canonical(accel) {
  const p = parseAccelerator(accel);
  if (!p) return null;
  return `${p.mods.join('+')}${p.mods.length ? '+' : ''}${p.key}`;
}

// 由修饰键集合 + 主键拼出 canonical 键（排序去重，供事件与注册共用）
export function composeCanonical(mods, key) {
  const sorted = [...new Set(mods)].sort();
  const k = String(key ?? '').toLowerCase();
  return `${sorted.join('+')}${sorted.length ? '+' : ''}${k}`;
}

// 平台的标准主修饰键：macOS 是 Cmd(meta)，Windows/Linux 是 Ctrl(ctrl)。
// 配置里写的 Ctrl 是「平台中立的主修饰角色」，映射时查这张表，不做字符串替换。
export const PLATFORM_STANDARD_MODIFIER = Object.freeze({
  darwin: {
    platform: 'darwin',
    primary: 'meta',
    labels: { ctrl: 'Ctrl', meta: 'Cmd', alt: 'Option', shift: 'Shift' },
    order: ['meta', 'ctrl', 'alt', 'shift'],
  },
  win32: {
    platform: 'win32',
    primary: 'ctrl',
    labels: { ctrl: 'Ctrl', meta: 'Win', alt: 'Alt', shift: 'Shift' },
    order: ['ctrl', 'meta', 'alt', 'shift'],
  },
  linux: {
    platform: 'linux',
    primary: 'ctrl',
    labels: { ctrl: 'Ctrl', meta: 'Super', alt: 'Alt', shift: 'Shift' },
    order: ['ctrl', 'meta', 'alt', 'shift'],
  },
});

export function platformModifierTable(platform = 'linux') {
  return PLATFORM_STANDARD_MODIFIER[platform] ?? PLATFORM_STANDARD_MODIFIER.linux;
}

function mapModsToPlatform(mods, platform) {
  const table = platformModifierTable(platform);
  const out = new Set();
  for (const m of mods) {
    if (m === 'ctrl' || m === 'meta') out.add(table.primary);
    else out.add(m);
  }
  return [...out].sort();
}

export function toPlatform(accel, platform = 'linux') {
  const p = parseAccelerator(accel);
  if (!p) return null;
  return { ...p, mods: mapModsToPlatform(p.mods, platform) };
}

// 注册键与按键事件匹配都用它（平台映射后再归一）
export function platformCanonical(accel, platform = 'linux') {
  const p = toPlatform(accel, platform);
  if (!p) return null;
  return composeCanonical(p.mods, p.key);
}

const DISPLAY_KEY_NAMES = {
  delete: 'Delete', del: 'Delete', backspace: 'Backspace',
  space: 'Space', ' ': 'Space', enter: 'Enter', return: 'Enter',
  escape: 'Esc', esc: 'Esc', tab: 'Tab', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown', arrowup: 'Up', arrowdown: 'Down',
  arrowleft: 'Left', arrowright: 'Right', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
};

function displayKey(key) {
  const k = String(key ?? '');
  if (DISPLAY_KEY_NAMES[k]) return DISPLAY_KEY_NAMES[k];
  if (/^f([1-9]|1[0-2])$/.test(k)) return k.toUpperCase();
  if (k.length === 1) return k.toUpperCase();
  return k;
}

// 面向用户的显示串：平台标准标签 + 平台惯用修饰键顺序
export function formatAccelerator(accel, platform = 'linux') {
  const p = toPlatform(accel, platform);
  if (!p) return null;
  const table = platformModifierTable(platform);
  const ordered = table.order.filter((m) => p.mods.includes(m));
  for (const m of p.mods) if (!ordered.includes(m)) ordered.push(m);
  return [...ordered.map((m) => table.labels[m] ?? m), displayKey(p.key)].join('+');
}

// DOM 风格键盘事件 → 平台映射后的 canonical 键（与注册键同一套映射）
export function keyEventToAccelerator(event = {}, platform = 'linux') {
  const mods = [];
  if (event.ctrlKey) mods.push('ctrl');
  if (event.metaKey) mods.push('meta');
  if (event.altKey) mods.push('alt');
  if (event.shiftKey) mods.push('shift');
  let key = String(event.key ?? '').trim().toLowerCase();
  if (!key) {
    const code = String(event.code ?? '');
    const letter = /^Key([A-Z])$/.exec(code);
    const digit = /^Digit([0-9])$/.exec(code);
    const fn = /^F([1-9]|1[0-2])$/.exec(code);
    if (letter) key = letter[1].toLowerCase();
    else if (digit) key = digit[1];
    else if (fn) key = `f${fn[1]}`;
    else return null;
  }
  if (['shift', 'control', 'ctrl', 'alt', 'meta', 'command'].includes(key)) return null; // 纯修饰键按下
  if (key === 'spacebar') key = 'space';
  return composeCanonical(mapModsToPlatform(mods, platform), key);
}

// ── 版本与系统保留清单 ──────────────────────────────────────────────────────
//
// 系统保留的组合随操作系统版本变化（输入法切换、任务切换、截图……），
// 不能写死在代码里。清单放在本地配置中，按平台与版本范围筛选；
// 启动时由后台任务加载，注册前先比对。

export function parseVersion(v) {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

function compareVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

// 条目可带 since/until。版本无法解析时保守纳入（fail closed），
// 宁可不抢键，也不能把系统组合误当成可用。
export function versionInRange(osVersion, entry = {}) {
  if (!entry.since && !entry.until) return true;
  const v = parseVersion(osVersion);
  if (!v) return true;
  if (entry.since && compareVersion(v, parseVersion(entry.since) ?? [0, 0, 0]) < 0) return false;
  if (entry.until && compareVersion(v, parseVersion(entry.until) ?? [999, 0, 0]) > 0) return false;
  return true;
}

function reservedEntryOf(raw) {
  if (typeof raw === 'string') return { combo: raw, note: null };
  if (raw && typeof raw === 'object' && raw.combo) {
    return { combo: raw.combo, note: raw.note ?? null, since: raw.since, until: raw.until };
  }
  return null;
}

// 从本地配置对象挑出当前平台 + 当前系统版本适用的保留组合。
// 配置形如 { common: [...], platforms: { win32: [...], darwin: [...], linux: [...] } }，
// 也接受扁平数组。平台缺失就只取 common，绝不回退到别的平台。
export function reservedFromConfig(config, { platform = 'linux', osVersion = null } = {}) {
  const out = [];
  const push = (raw) => {
    const entry = reservedEntryOf(raw);
    if (!entry) return;
    if (!versionInRange(osVersion, entry)) return;
    out.push(entry);
  };
  if (Array.isArray(config)) {
    for (const raw of config) push(raw);
  } else if (config && typeof config === 'object') {
    for (const raw of config.common ?? []) push(raw);
    for (const raw of config.platforms?.[platform] ?? []) push(raw);
  }
  return out;
}

export async function loadReservedConfig(path, { platform = 'linux', osVersion = null, readFile = fsReadFile } = {}) {
  try {
    const text = await readFile(path, 'utf8');
    const config = JSON.parse(String(text));
    return { ok: true, entries: reservedFromConfig(config, { platform, osVersion }), config };
  } catch (error) {
    return { ok: false, reason: 'reserved-config-unavailable', error: String(error?.message ?? error), entries: [] };
  }
}

// 启动时的后台加载：start() 立即返回，status 从 loading 变为 ready/failed。
// 注册时若还没加载完，登记会被拒绝（reserved-pending），避免抢在清单落地前
// 占住系统组合；加载失败时降级为“无保留清单”，并在注册结果上带 warning。
export function createReservedLoader({ path, platform = 'linux', osVersion = null, readFile = fsReadFile } = {}) {
  let status = 'idle';
  let entries = [];
  let error = null;
  let promise = null;

  function start() {
    if (promise) return promise;
    status = 'loading';
    promise = loadReservedConfig(path, { platform, osVersion, readFile }).then((result) => {
      if (result.ok) {
        entries = result.entries;
        status = 'ready';
      } else {
        entries = [];
        status = 'failed';
        error = result.error;
      }
      return result;
    });
    return promise;
  }

  return {
    get status() { return status; },
    get entries() { return entries; },
    get error() { return error; },
    start,
    ready() { return promise ?? start(); },
    // 与注册表同一套平台映射
    isReserved(accel) { return isReserved(accel, entries, platform); },
  };
}

export function isReserved(accel, entries = [], platform = 'linux') {
  const key = platformCanonical(accel, platform);
  if (!key) return false;
  for (const raw of entries ?? []) {
    const entry = reservedEntryOf(raw);
    if (entry && platformCanonical(entry.combo, platform) === key) return true;
  }
  return false;
}

// 基线注册表：只保证「一个 canonical 组合键一个处理函数」，
// 不做平台保留/危险度/改键校验；完整策略见 createShortcutRegistry。
export function createRegistry() {
  const map = new Map();
  return {
    register(accel, handler) {
      const c = canonical(accel);
      if (!c) return { ok: false, reason: 'invalid' };
      if (map.has(c)) return { ok: false, reason: 'conflict', existing: map.get(c) };
      map.set(c, handler);
      return { ok: true, key: c };
    },
    unregister(accel) {
      const c = canonical(accel);
      return map.delete(c);
    },
    // 事件触发：修饰键集合与主键都要对上
    trigger(accel) {
      const c = canonical(accel);
      if (!c || !map.has(c)) return { fired: false };
      map.get(c)();
      return { fired: true };
    },
    list() { return [...map.keys()].sort(); },
  };
}

// ── 危险度与激活防护 ────────────────────────────────────────────────────────
//
// 破坏性由操作本身定出，确认形态也由它定出：
//   safe         无需确认
//   destructive  可撤销（如删除文本块）→ 二次确认
//   irreversible 不可撤销（如清空当天草稿）→ 按住更久（默认 800ms）
// 未知危险度按 irreversible 处理（fail safe）。

export const DANGER_SAFE = 'safe';
export const DANGER_DESTRUCTIVE = 'destructive';
export const DANGER_IRREVERSIBLE = 'irreversible';
const DANGER_ORDER = [DANGER_SAFE, DANGER_DESTRUCTIVE, DANGER_IRREVERSIBLE];

export const DEFAULT_HOLD_MS = 800;

export function normalizeDanger(danger) {
  return DANGER_ORDER.includes(danger) ? danger : DANGER_IRREVERSIBLE;
}

export function confirmationFor(danger, { holdMs = DEFAULT_HOLD_MS } = {}) {
  const level = normalizeDanger(danger);
  if (level === DANGER_SAFE) return { kind: 'none' };
  if (level === DANGER_DESTRUCTIVE) return { kind: 'confirm', prompt: '再次确认' };
  return { kind: 'hold', holdMs };
}

// 单键组合（没有任何修饰键）离常用操作太近，危险操作不许绑。
export function isSingleKey(accel) {
  const p = parseAccelerator(accel);
  return !!p && p.mods.length === 0;
}

// 作用域策略：全局快捷键随处可用，但与系统/其它应用共享组合空间；
// 危险动作只允许应用内（全局注册的危险动作一律拒绝）。
export const SCOPE_APP = 'app';
export const SCOPE_GLOBAL = 'global';

export function scopeAllowedForDanger(danger, scope) {
  return scope !== SCOPE_GLOBAL || normalizeDanger(danger) === DANGER_SAFE;
}

// ── 无障碍替代入口 ──────────────────────────────────────────────────────────
//
// 读屏软件会占用大量组合键，启用后应用部分快捷键收不到，不能只依赖快捷键。
// 每个动作都自动得到一个可搜索命令面板条目；另有菜单路径时一并返回。
// 替代入口与快捷键共用同一处理函数与同一启用/确认判定。

export function alternativesFor(action) {
  if (!action) return [];
  const out = [{ kind: 'palette', id: action.id, title: action.label ?? action.id }];
  if (action.menuPath) out.unshift({ kind: 'menu', id: action.id, path: action.menuPath });
  return out;
}

// ── 注册表 ──────────────────────────────────────────────────────────────────
//
// 核心不变量：同一个 canonical 组合键在注册表里只能出现一次。
// 后注册者不得静默覆盖先注册者；冲突直接拒绝并返回占用者。

function normalizeAction(action, platform) {
  if (!action || typeof action !== 'object') return { ok: false, reason: 'invalid-action' };
  const id = String(action.id ?? '').trim();
  if (!id) return { ok: false, reason: 'missing-id' };
  const parsed = parseAccelerator(action.accel);
  if (!parsed) return { ok: false, reason: 'invalid', id, accel: action.accel };
  const danger = normalizeDanger(action.danger);
  const scope = action.scope === SCOPE_GLOBAL ? SCOPE_GLOBAL : SCOPE_APP;
  const key = platformCanonical(action.accel, platform);
  const holdMs = Number.isFinite(action.holdMs) && action.holdMs >= 0 ? Math.trunc(action.holdMs) : DEFAULT_HOLD_MS;
  return {
    ok: true,
    record: {
      id,
      label: String(action.label ?? id),
      accel: action.accel,
      key,
      display: formatAccelerator(action.accel, platform),
      danger,
      scope,
      confirmation: confirmationFor(danger, { holdMs }),
      enabled: action.enabled !== false,
      menuPath: action.menuPath ?? null,
      handler: typeof action.handler === 'function' ? action.handler : null,
    },
  };
}

export function createShortcutRegistry({ platform = 'linux', reserved = null } = {}) {
  const records = new Map(); // id -> record
  const byKey = new Map();   // canonical key -> id
  let reservedSource = reserved; // 数组，或 createReservedLoader() 的返回值
  let degraded = false;
  const log = [];

  function currentReserved() {
    if (Array.isArray(reservedSource)) return { status: 'ready', entries: reservedSource };
    if (reservedSource && typeof reservedSource === 'object') {
      return { status: reservedSource.status ?? 'ready', entries: reservedSource.entries ?? [] };
    }
    return { status: 'ready', entries: [] };
  }

  function conflictMessage(accel, existing) {
    return `组合键 “${formatAccelerator(accel, platform) ?? accel}” 已被「${existing.label}」占用，未注册。`;
  }

  function rejectConflict(accel, existing) {
    return {
      ok: false,
      reason: 'conflict',
      accel,
      key: platformCanonical(accel, platform),
      existing: { id: existing.id, label: existing.label, accel: existing.accel },
      conflictWith: existing.id,
      message: conflictMessage(accel, existing),
    };
  }

  function reservedReason(accel, entries) {
    const hit = entries.find((raw) => {
      const entry = reservedEntryOf(raw);
      return entry && platformCanonical(entry.combo, platform) === platformCanonical(accel, platform);
    });
    const entry = reservedEntryOf(hit);
    return {
      ok: false,
      reason: 'system-reserved',
      accel,
      key: platformCanonical(accel, platform),
      reservedBy: entry?.note ?? '系统',
      message: `组合键 “${formatAccelerator(accel, platform) ?? accel}” 被系统保留（${entry?.note ?? '系统'}），不能注册。`,
    };
  }

  function unsafeSingleKey(accel, danger) {
    return {
      ok: false,
      reason: 'unsafe-single-key',
      accel,
      danger,
      message: `“${formatAccelerator(accel, platform) ?? accel}” 是单键组合，${danger} 操作不能绑定单键；请加修饰键或改用需按住/二次确认的入口。`,
    };
  }

  function register(action) {
    const norm = normalizeAction(action, platform);
    if (!norm.ok) return norm;
    const rec = norm.record;

    if (records.has(rec.id)) {
      return { ok: false, reason: 'duplicate-id', id: rec.id, message: `动作「${rec.label}」已注册。` };
    }

    const reservedNow = currentReserved();
    if (reservedNow.status === 'loading') {
      return { ok: false, reason: 'reserved-pending', id: rec.id, message: '系统保留清单尚未加载完成，暂缓注册。' };
    }
    if (reservedNow.status === 'failed') degraded = true; // 加载失败：降级继续，但带 warning

    if (reservedNow.entries.length && isReserved(rec.accel, reservedNow.entries, platform)) {
      return { ...reservedReason(rec.accel, reservedNow.entries), id: rec.id };
    }

    if (byKey.has(rec.key)) {
      return { ...rejectConflict(rec.accel, records.get(byKey.get(rec.key))), id: rec.id };
    }

    if (rec.danger !== DANGER_SAFE && isSingleKey(rec.accel)) {
      return { ...unsafeSingleKey(rec.accel, rec.danger), id: rec.id };
    }

    if (!scopeAllowedForDanger(rec.danger, rec.scope)) {
      return {
        ok: false,
        reason: 'dangerous-global',
        id: rec.id,
        message: `「${rec.label}」是 ${rec.danger} 操作，不能注册为全局快捷键。`,
      };
    }

    records.set(rec.id, rec);
    byKey.set(rec.key, rec.id);
    const result = { ok: true, id: rec.id, key: rec.key, record: rec, alternatives: alternativesFor(rec) };
    if (degraded) result.warning = 'reserved-list-unavailable';
    return result;
  }

  function get(id) { return records.get(id) ?? null; }
  function getByAccel(accel) {
    const key = platformCanonical(accel, platform);
    return key && byKey.has(key) ? records.get(byKey.get(key)) : null;
  }

  // 实时校验：改键对话框每敲一个组合就调用它；保存按钮只在 ok 时可点。
  function validateRebind(id, accel) {
    const rec = records.get(id);
    if (!rec) return { ok: false, reason: 'unknown-action', message: '未知动作。' };
    const key = platformCanonical(accel, platform);
    if (!key) return { ok: false, reason: 'invalid', message: '组合键无法解析。' };
    if (key === rec.key) return { ok: true, unchanged: true, key };

    const otherId = byKey.get(key);
    if (otherId && otherId !== id) {
      const other = records.get(otherId);
      return {
        ok: false,
        reason: 'conflict',
        conflictWith: otherId,
        existing: { id: other.id, label: other.label, accel: other.accel },
        message: `与「${other.label}」冲突：${formatAccelerator(other.accel, platform) ?? other.accel} 已占用。`,
      };
    }

    const reservedNow = currentReserved();
    if (reservedNow.entries.length && isReserved(accel, reservedNow.entries, platform)) {
      const reason = reservedReason(accel, reservedNow.entries);
      return { ...reason, id };
    }
    if (rec.danger !== DANGER_SAFE && isSingleKey(accel)) {
      return { ...unsafeSingleKey(accel, rec.danger), id };
    }
    return { ok: true, key };
  }

  // 保存按钮的可用态与校验共用同一个判定，不存在“保存成功才发现不生效”。
  function canSaveRebind(id, accel) { return validateRebind(id, accel).ok; }

  // 改键提交：校验不通过就原样保留旧键，并返回给界面当场提示。
  function rebind(id, accel) {
    const check = validateRebind(id, accel);
    if (!check.ok) return check;
    const rec = records.get(id);
    if (check.unchanged) return { ok: true, unchanged: true, record: rec };
    const parsed = parseAccelerator(accel);
    if (parsed) {
      byKey.delete(rec.key);
      rec.accel = accel;
      rec.key = platformCanonical(accel, platform);
      rec.display = formatAccelerator(accel, platform);
      byKey.set(rec.key, id);
    }
    return { ok: true, record: rec, alternatives: alternativesFor(rec) };
  }

  function unregister(id) {
    const rec = records.get(id);
    if (!rec) return false;
    byKey.delete(rec.key);
    records.delete(id);
    return true;
  }

  // 分发：启用状态 → 焦点门 → 确认/按住门 → 处理函数。
  function trigger(accelOrEvent, options = {}) {
    const { focused = true, heldMs = 0, confirmed = false, enabled } = options;
    const key = typeof accelOrEvent === 'object'
      ? keyEventToAccelerator(accelOrEvent, platform)
      : platformCanonical(accelOrEvent, platform);
    if (!key || !byKey.has(key)) return { fired: false, reason: 'unbound', key };
    const id = byKey.get(key);
    const rec = records.get(id);
    if (!rec.enabled || enabled === false) return { fired: false, reason: 'disabled', id, key };
    if (rec.scope === SCOPE_APP && focused === false) return { fired: false, reason: 'not-focused', id, key };
    const gate = rec.confirmation;
    if (gate.kind === 'confirm' && confirmed !== true) {
      return { fired: false, reason: 'needs-confirmation', id, key };
    }
    if (gate.kind === 'hold' && heldMs < gate.holdMs) {
      return { fired: false, reason: 'needs-hold', id, key, requiredMs: gate.holdMs, heldMs };
    }
    if (typeof rec.handler === 'function') rec.handler({ id, key, via: 'shortcut', scope: rec.scope });
    log.push(id);
    return { fired: true, id, key, via: 'shortcut', scope: rec.scope };
  }

  // 无障碍替代入口：读屏占键时从这里触发同一动作（菜单/命令面板）。
  // 确认形态照旧生效，只是绕开了组合键捕获。
  function invoke(id, options = {}) {
    const rec = records.get(id);
    if (!rec) return { fired: false, reason: 'unknown-action', id };
    if (!rec.enabled || options.enabled === false) return { fired: false, reason: 'disabled', id };
    const gate = rec.confirmation;
    if (gate.kind === 'confirm' && options.confirmed !== true) return { fired: false, reason: 'needs-confirmation', id };
    if (gate.kind === 'hold' && (options.heldMs ?? 0) < gate.holdMs) return { fired: false, reason: 'needs-hold', id, requiredMs: gate.holdMs };
    if (typeof rec.handler === 'function') rec.handler({ id, via: options.via ?? 'palette', scope: rec.scope });
    log.push(id);
    return { fired: true, id, via: options.via ?? 'palette', alternatives: alternativesFor(rec) };
  }

  // 确定性重放：响应只由输入与注册表决定，不含时间/随机/计数。
  // 同一串按键重放两次，响应序列 deepEqual。
  function replay(sequence = []) {
    return sequence.map((item) => trigger(item.key ?? item.accel ?? item, item));
  }

  // 菜单/提示里能显示的快捷键：只显示真正注册成功的绑定，被拒绝的那条不显示。
  function visibleAccelerators(actionIds = [...records.keys()]) {
    return actionIds
      .filter((id) => records.has(id))
      .map((id) => ({ id, label: records.get(id).label, accel: records.get(id).display, key: records.get(id).key }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  return {
    platform,
    register,
    unregister,
    get,
    getByAccel,
    validateRebind,
    canSaveRebind,
    rebind,
    trigger,
    invoke,
    replay,
    visibleAccelerators,
    alternativesFor: (id) => alternativesFor(records.get(id)),
    list: () => [...records.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    keys: () => [...byKey.keys()].sort(),
    get degraded() { return degraded; },
    get callLog() { return [...log]; },
    resetLog() { log.length = 0; },
    setReserved(source) { reservedSource = source; },
    ready() {
      return reservedSource && typeof reservedSource.ready === 'function'
        ? reservedSource.ready()
        : Promise.resolve({ ok: true, entries: currentReserved().entries });
    },
  };
}

// ── 全局 vs 应用内：按可用性与冲突面两个指标对照 ─────────────────────────────

export const DEFAULT_KEY_POOL = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('');
export const DEFAULT_MODIFIER_SETS = [
  [], ['ctrl'], ['shift'], ['alt'], ['meta'],
  ['ctrl', 'shift'], ['ctrl', 'alt'], ['alt', 'shift'], ['ctrl', 'meta'],
  ['ctrl', 'alt', 'shift'], ['ctrl', 'shift', 'meta'],
];

export function enumerateCandidateCombinations({ keys = DEFAULT_KEY_POOL, modifierSets = DEFAULT_MODIFIER_SETS } = {}) {
  const out = new Set();
  for (const mods of modifierSets) for (const k of keys) out.add(composeCanonical(mods, k));
  return [...out].sort();
}

// 冲突面 = 绑定里撞上系统保留或其它应用已占用组合的数量（+ 内部重复）。
// 可用性 = 各种焦点状态下动作仍可触发的比例。
export function scopeMetrics(actions = [], {
  scope = SCOPE_APP,
  platform = 'linux',
  reserved = [],
  occupied = [],
  focusFraction = 0.75,
  candidates = enumerateCandidateCombinations(),
} = {}) {
  const candidateCount = Array.isArray(candidates) ? candidates.length : candidates;
  const entries = actions.map((a) => {
    const norm = normalizeAction(a, platform);
    return norm.ok ? norm.record : null;
  }).filter(Boolean);

  const reservedHits = entries.filter((r) => isReserved(r.accel, reserved, platform));
  const occupiedHits = scope === SCOPE_GLOBAL
    ? entries.filter((r) => (occupied ?? []).some((o) => platformCanonical(o, platform) === r.key))
    : [];
  const dupes = entries.filter((r, i) => entries.findIndex((x) => x.key === r.key) !== i);
  const conflictSurface = reservedHits.length + occupiedHits.length + dupes.length;

  const reachable = scope === SCOPE_GLOBAL
    ? entries.reduce((sum, r) => sum + (scopeAllowedForDanger(r.danger, SCOPE_GLOBAL) ? 1 : focusFraction), 0)
    : entries.length * focusFraction;
  const availability = entries.length ? reachable / entries.length : 0;

  return {
    scope,
    actionCount: entries.length,
    candidateCount,
    availability,
    conflictSurface,
    conflictRate: candidateCount ? conflictSurface / candidateCount : 0,
    reservedHits: reservedHits.map((r) => r.id),
    occupiedHits: occupiedHits.map((r) => r.id),
    duplicateHits: dupes.map((r) => r.id),
    // 同一份输入重算两次一致
    fingerprint: JSON.stringify({
      scope, platform,
      actions: entries.map((r) => [r.id, r.key, r.danger]),
      reserved: (reserved ?? []).map((r) => reservedEntryOf(r)?.combo).filter(Boolean).sort(),
      occupied: [...(occupied ?? [])].sort(),
      focusFraction,
    }),
  };
}

// 规则：冲突面必须低于风险预算；只有可用性提升足够大时才值得换成全局。
export function compareScopes(actions, {
  platform = 'linux',
  reserved = [],
  occupied = [],
  focusFraction = 0.75,
  maxConflictRate = 0.02,
  minAvailabilityGain = 0.25,
  candidates = enumerateCandidateCombinations(),
} = {}) {
  const app = scopeMetrics(actions, { scope: SCOPE_APP, platform, reserved, occupied, focusFraction, candidates });
  const global = scopeMetrics(actions, { scope: SCOPE_GLOBAL, platform, reserved, occupied, focusFraction, candidates });
  const withinBudget = global.conflictRate <= maxConflictRate;
  const enoughGain = global.availability - app.availability >= minAvailabilityGain;
  const recommendation = withinBudget && enoughGain ? SCOPE_GLOBAL : SCOPE_APP;
  return {
    options: { app, global },
    rule: { maxConflictRate, minAvailabilityGain },
    checks: { withinBudget, enoughGain },
    recommendation,
    reason: recommendation === SCOPE_GLOBAL
      ? '全局冲突面在预算内，且可用性提升达到阈值。'
      : `全局冲突面 ${(global.conflictRate * 100).toFixed(1)}% 超出 ${(maxConflictRate * 100).toFixed(0)}% 预算（或可用性提升不足），选应用内。`,
  };
}
