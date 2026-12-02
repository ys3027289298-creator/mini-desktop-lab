// 快捷键模块：解析/归一化、平台标准修饰键映射、应用内注册表，
// 以及与菜单解耦的独立快捷键表、跨来源冲突收敛、焦点判定、
// 危险度分级、可用组合容量模型、单一状态源与确定性序列重放。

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

// ── 平台差异：映射规则由「平台的标准修饰键」表定出，不做字符串替换 ──────────
//
// 配置里写的 Ctrl 是“平台中立的主修饰角色”。映射时查这张表，把 ctrl/meta
// 角色统一换成目标平台的标准主修饰键：macOS(darwin) 是 Cmd（内部 canonical
// 为 meta），Windows(win32)/Linux 是 Ctrl（canonical 为 ctrl）。
// 这样 Control/Cmd/Command/Super/Win 等别名、组合键、去重都由解析器处理；
// 而 accel.replace('Ctrl', 'Cmd') 认不出 'Control+S' 这类别名，也无法保证
// 组合顺序与去重，正是要淘汰的写法。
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

// 把解析后的修饰键集合映射到目标平台：ctrl 与 meta 都表示“主修饰角色”，
// 归一到该平台的标准主键；alt/shift 语义跨平台不变（显示标签另算）。
function mapModsToPlatform(mods, platform) {
  const table = platformModifierTable(platform);
  const out = new Set();
  for (const m of mods) {
    if (m === 'ctrl' || m === 'meta') out.add(table.primary);
    else out.add(m);
  }
  return [...out].sort();
}

// 平台映射后的结构化结果（保持基线行为：darwin 上 ctrl→meta，其它平台 meta→ctrl）
export function toPlatform(accel, platform = 'linux') {
  const p = parseAccelerator(accel);
  if (!p) return null;
  return { ...p, mods: mapModsToPlatform(p.mods, platform) };
}

// 平台映射后的 canonical 键：注册键与按键事件匹配都用它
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

// 面向用户的显示串：平台标准标签 + 平台惯用修饰键顺序，例如
// formatAccelerator('Ctrl+S','darwin') === 'Cmd+S'
// formatAccelerator('Control+Shift+S','darwin') === 'Cmd+Shift+S'（字符串替换做不到）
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

// ── 危险度分级与作用域策略 ──────────────────────────────────────────────────
// 取舍：全局快捷键随处可用但组合空间与系统/其它应用共享、冲突概率高；
// 应用内快捷键只在窗口聚焦时分发、安全，但用户切回窗口才能用。
// 按操作危险程度分配：保存/撤销这类无害(safe)动作才允许 global；
// 删除这类危险(dangerous)动作只允许 app（焦点门兜底）。
export const SCOPE_APP = 'app';
export const SCOPE_GLOBAL = 'global';
export const DANGER_SAFE = 'safe';
export const DANGER_DANGEROUS = 'dangerous';

export function scopeAllowedForDanger(danger, scope) {
  if (scope === SCOPE_APP) return true;
  return danger === DANGER_SAFE;
}

// 不直接拒绝时的规范化：危险动作即使误标 global 也强制收回应用内
export function resolveScope(action = {}) {
  if (action.scope === SCOPE_GLOBAL && action.danger === DANGER_DANGEROUS) return SCOPE_APP;
  return action.scope === SCOPE_GLOBAL ? SCOPE_GLOBAL : SCOPE_APP;
}

// 校验并规范化一条快捷键表记录；返回 { ok:true, record } 或 { ok:false, reason }
export function normalizeAction(action, { platform = 'linux' } = {}) {
  if (!action || typeof action !== 'object') return { ok: false, reason: 'invalid-action' };
  const id = String(action.id ?? '').trim();
  if (!id) return { ok: false, reason: 'missing-id' };
  if (typeof action.handler !== 'function' && action.handler !== undefined && action.handler !== null) {
    return { ok: false, reason: 'bad-handler', id };
  }
  const parsed = parseAccelerator(action.accel);
  if (!parsed) return { ok: false, reason: 'invalid', id, accel: action.accel };
  const scope = action.scope === SCOPE_GLOBAL ? SCOPE_GLOBAL : SCOPE_APP;
  const danger = action.danger === DANGER_DANGEROUS ? DANGER_DANGEROUS : DANGER_SAFE;
  if (!scopeAllowedForDanger(danger, scope)) {
    return { ok: false, reason: 'dangerous-global', id, danger, scope, accel: action.accel };
  }
  const key = platformCanonical(action.accel, platform);
  return {
    ok: true,
    record: {
      id,
      label: action.label ?? id,
      accel: action.accel,
      key,
      display: formatAccelerator(action.accel, platform),
      mods: parsed.mods,
      mainKey: parsed.key,
      scope,
      danger,
      enabled: action.enabled !== false,
      checked: action.checked,
      group: action.group,
      handler: typeof action.handler === 'function' ? action.handler : null,
    },
  };
}

// 独立维护的快捷键表（方案 B 的权威绑定表）：按 id 与平台映射键双索引，
// 同组合（大小写/别名/顺序等价）注册第二次直接 conflict。
export function createBindingTable(actions = [], { platform = 'linux' } = {}) {
  const byId = new Map();
  const byKey = new Map();
  const rejected = [];

  function add(action) {
    const r = normalizeAction(action, { platform });
    if (!r.ok) {
      rejected.push({ action, ...r });
      return r;
    }
    const rec = r.record;
    if (byId.has(rec.id)) {
      const res = { ok: false, reason: 'duplicate-id', id: rec.id };
      rejected.push({ action, ...res });
      return res;
    }
    if (byKey.has(rec.key)) {
      const res = { ok: false, reason: 'conflict', key: rec.key, existing: byKey.get(rec.key) };
      rejected.push({ action, ...res });
      return res;
    }
    byId.set(rec.id, rec);
    byKey.set(rec.key, rec.id);
    return { ok: true, id: rec.id, key: rec.key };
  }

  for (const a of actions ?? []) add(a);

  return {
    platform,
    add,
    get: (id) => byId.get(id) ?? null,
    idOfKey: (key) => byKey.get(key) ?? null,
    list: () => [...byId.values()],
    keys: () => [...byKey.keys()].sort(),
    rejected: () => [...rejected],
    size: () => byId.size,
  };
}

// ── 可用快捷键容量：候选组合数 − 系统/其它应用已占用组合数 ───────────────────
// 差（剩余可用数）越小，占用密度越高，随机一个候选撞上已占用组合的概率越高。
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

// 计数层面的式子：available = candidates - occupied（占用超出候选宇宙时夹到 0）
export function capacityCounts({ candidates, occupied } = {}) {
  const candidateCount = typeof candidates === 'number' ? candidates
    : Array.isArray(candidates) ? candidates.length : 0;
  const occupiedRaw = typeof occupied === 'number' ? occupied
    : Array.isArray(occupied) ? occupied.length : 0;
  const occupiedCount = Math.max(0, Math.min(occupiedRaw, candidateCount));
  const availableCount = candidateCount - occupiedCount;
  const occupiedDensity = candidateCount > 0 ? occupiedCount / candidateCount : 0;
  return {
    candidateCount,
    occupiedCount,
    availableCount,
    gap: availableCount, // 题目里的“差”
    occupiedDensity,
    conflictProbability: occupiedDensity,
  };
}

// 差越小 → 冲突概率越高：风险就是占用密度 1 - available/candidates
export function conflictRiskFromGap({ candidateCount, gap } = {}) {
  if (!candidateCount) return 0;
  const available = Math.max(0, Math.min(gap, candidateCount));
  return (candidateCount - available) / candidateCount;
}

// n 个已选组合中至少一个撞上占用集的概率：精确模型 1-(1-p)^n 与线性近似 n*p
export function collisionModels(n, p) {
  const exact = 1 - Math.pow(1 - p, n);
  const linear = Math.min(1, n * p);
  const errorPct = exact > 0 ? (Math.abs(linear - exact) / exact) * 100 : 0;
  return { n, p, exact, linear, linearErrorPct: errorPct };
}

// 表格层面的容量报告：把占用表/保留表归一到候选宇宙后计数（纯函数，重算一致）
export function capacityReport(occupiedAccels = [], { candidates = enumerateCandidateCombinations(), platform = 'linux', reserved = [] } = {}) {
  const pool = new Set(candidates.map((c) => canonical(c) ?? c).filter(Boolean));
  const occ = new Set();
  for (const a of occupiedAccels ?? []) {
    const k = platformCanonical(a, platform) ?? canonical(a);
    if (k && pool.has(k)) occ.add(k);
  }
  const res = new Set();
  for (const a of reserved ?? []) {
    const k = platformCanonical(a, platform) ?? canonical(a);
    if (k) res.add(k);
  }
  const reservedInPool = [...res].filter((k) => pool.has(k) && !occ.has(k)).length;
  const counts = capacityCounts({ candidates: pool.size, occupied: occ.size });
  const availableCombinations = [...pool].filter((k) => !occ.has(k) && !res.has(k)).sort();
  return {
    ...counts,
    reservedCount: res.size,
    reservedInPool,
    // 严格可用：候选 − 占用 − 系统保留
    usableCount: Math.max(0, counts.availableCount - reservedInPool),
    riskBand: counts.occupiedDensity < 0.01 ? 'low' : counts.occupiedDensity < 0.05 ? 'medium' : 'high',
    availableCombinations,
  };
}

// ── 跨来源冲突：菜单自带 accel 与独立表各注册一次时，系统只响应一个 ───────────

// 递归收集菜单树里的绑定
export function collectMenuBindings(menu, { platform = 'linux' } = {}) {
  const out = [];
  const walk = (items, path = []) => {
    for (const it of items ?? []) {
      if (!it || it.type === 'separator') continue;
      if (it.accel) {
        out.push({
          source: 'menu',
          id: it.id ?? null,
          accel: it.accel,
          key: platformCanonical(it.accel, platform) ?? canonical(it.accel),
          path: [...path, it.id ?? '?'].filter(Boolean).join('/'),
        });
      }
      if (it.submenu) walk(it.submenu, [...path, it.id ?? '?']);
    }
  };
  walk(menu);
  return out;
}

// 收集独立表（BindingTable 或 action 数组）里的绑定
export function collectTableBindings(source, { platform = 'linux' } = {}) {
  const records = Array.isArray(source) ? source : source?.list?.() ?? [];
  const out = [];
  for (const r of records) {
    if (!r) continue;
    if (r.key && r.accel) {
      out.push({ source: 'table', id: r.id, accel: r.accel, key: r.key });
    } else {
      const normalized = normalizeAction(r, { platform });
      if (normalized.ok) {
        out.push({ source: 'table', id: normalized.record.id, accel: normalized.record.accel, key: normalized.record.key });
      }
    }
  }
  return out;
}

function groupByKey(entries) {
  const groups = new Map();
  for (const e of entries) {
    if (!groups.has(e.key)) groups.set(e.key, []);
    groups.get(e.key).push(e);
  }
  return groups;
}

// 找出所有被 ≥2 个注册来源/条目占用的 canonical 组合（含菜单内部重复与跨源重复）
export function findRegistrationConflicts({ menu = [], table = [], platform = 'linux' } = {}) {
  const entries = [
    ...collectMenuBindings(menu, { platform }),
    ...collectTableBindings(table, { platform }),
  ];
  const conflicts = [];
  for (const [key, group] of groupByKey(entries)) {
    if (group.length < 2) continue;
    conflicts.push({
      key,
      count: group.length,
      sources: group.map((e) => ({ source: e.source, id: e.id, accel: e.accel, path: e.path ?? null })),
    });
  }
  return conflicts.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// 收敛成“每个组合只注册一次”的权威计划：表为权威，菜单同键条目被取代；
// 菜单独有键保留为 menu 来源。同时返回全部冲突与被取代的菜单条目。
export function unifyBindings({ menu = [], table = [], platform = 'linux' } = {}) {
  const tableBindings = collectTableBindings(table, { platform });
  const menuBindings = collectMenuBindings(menu, { platform });
  const conflicts = findRegistrationConflicts({ menu, table, platform });
  const planMap = new Map();
  for (const b of tableBindings) {
    if (!planMap.has(b.key)) {
      planMap.set(b.key, { key: b.key, id: b.id, accel: b.accel, owner: 'table' });
    }
  }
  const superseded = [];
  for (const b of menuBindings) {
    const existing = planMap.get(b.key);
    if (existing) {
      if (existing.owner === 'table') {
        superseded.push({ key: b.key, menuId: b.id, tableId: existing.id, accel: b.accel });
      }
    } else {
      planMap.set(b.key, { key: b.key, id: b.id, accel: b.accel, owner: 'menu' });
    }
  }
  const plan = [...planMap.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { plan, conflicts, superseded, registrations: plan.length };
}

// 模拟系统级热键后端：同一组合只接受一个注册者，第二次注册返回冲突。
// 这复现了“菜单和快捷键各注册一次，系统只会响应一个”的机制。
export function createHotkeyBackend() {
  const owners = new Map();
  return {
    register(key, owner = key) {
      if (owners.has(key)) return { ok: false, reason: 'occupied', key, owner: owners.get(key) };
      owners.set(key, owner);
      return { ok: true, key, owner };
    },
    unregister(key) { return owners.delete(key); },
    ownerOf(key) { return owners.get(key) ?? null; },
    size() { return owners.size; },
    keys() { return [...owners.keys()].sort(); },
  };
}

// ── 两种绑定方式对照：冲突数 + 维护成本，按这两项排序选一个 ───────────────────
// 成本模型（权重透明，可按团队口径调整）：
//   editPoint     每改一个绑定需要手工触碰的位置数（内联=菜单条目；权威表=表行；双写=两处）
//   syncLink      两处必须手工保持一致的同步链数（只有“菜单+表双写”存在）
//   couplingPoint 分发链路与菜单启用状态耦合的绑定数（内联/双写的菜单路径存在；权威表为 0）
export const BINDING_COST_WEIGHTS = Object.freeze({ editPoint: 1, syncLink: 3, couplingPoint: 1 });

function duplicateKeys(bindings) {
  const seen = new Set();
  const dup = new Set();
  for (const b of bindings) {
    if (seen.has(b.key)) dup.add(b.key);
    seen.add(b.key);
  }
  return [...dup].sort();
}

function crossSourceKeys(menuBindings, tableBindings) {
  const tableKeys = new Set(tableBindings.map((b) => b.key));
  return [...new Set(menuBindings.map((b) => b.key).filter((k) => tableKeys.has(k)))].sort();
}

export function compareBindingStrategies({ menu = [], actions = [], platform = 'linux', weights = BINDING_COST_WEIGHTS } = {}) {
  const menuBindings = collectMenuBindings(menu, { platform });
  const table = createBindingTable(actions, { platform });
  const tableBindings = collectTableBindings(table, { platform });

  const menuDupKeys = duplicateKeys(menuBindings);
  const tableDupKeys = duplicateKeys(tableBindings);
  const crossKeys = crossSourceKeys(menuBindings, tableBindings);

  const costOf = (editPoints, syncLinks, couplingPoints) =>
    editPoints * weights.editPoint + syncLinks * weights.syncLink + couplingPoints * weights.couplingPoint;

  // 方案 A：绑定写在菜单项定义里，注册/分发都顺着菜单树
  const inlineMenu = {
    id: 'inline-menu',
    name: '写在菜单项定义里',
    decoupled: false,
    bindingSites: menuBindings.length,
    syncLinks: 0,
    couplingPoints: menuBindings.length,
    conflicts: menuDupKeys.length,
    conflictKeys: menuDupKeys,
    crossSourceConflicts: 0,
    unresolvedConflicts: menuDupKeys.length,
    costBreakdown: { editPoints: menuBindings.length, syncLinks: 0, couplingPoints: menuBindings.length },
    maintenanceCost: costOf(menuBindings.length, 0, menuBindings.length),
    note: '简单、绑定与菜单同处；但快捷键分发挂在菜单项启用状态上，菜单灰掉快捷键就死。',
  };

  // 过渡态 B0：解耦了，但菜单 accel 与独立表各写一份、靠手工同步
  const dualWrite = {
    id: 'table-dual-write',
    name: '独立表与菜单各维护一份',
    decoupled: true,
    bindingSites: menuBindings.length + tableBindings.length,
    syncLinks: tableBindings.length,
    couplingPoints: menuBindings.length,
    conflicts: menuDupKeys.length + tableDupKeys.length,
    conflictKeys: [...new Set([...menuDupKeys, ...tableDupKeys, ...crossKeys])].sort(),
    crossSourceConflicts: crossKeys.length,
    unresolvedConflicts: menuDupKeys.length + tableDupKeys.length + crossKeys.length,
    costBreakdown: {
      editPoints: menuBindings.length + tableBindings.length,
      syncLinks: tableBindings.length,
      couplingPoints: menuBindings.length,
    },
    maintenanceCost: costOf(
      menuBindings.length + tableBindings.length,
      tableBindings.length,
      menuBindings.length,
    ),
    note: '解耦但两处要同步；同一组合被两个来源各注册一次，系统只响应一个，冲突数最高。',
  };

  // 方案 B：独立快捷键表是唯一权威，菜单由表派生（accel 显示与 enabled 都读同一状态源）
  const authoritativeTable = {
    id: 'table-authoritative',
    name: '独立快捷键表为唯一权威，菜单派生',
    decoupled: true,
    bindingSites: tableBindings.length,
    syncLinks: 0,
    couplingPoints: 0,
    conflicts: tableDupKeys.length,
    conflictKeys: tableDupKeys,
    crossSourceConflicts: 0,
    reconciledCrossSource: crossKeys.length,
    unresolvedConflicts: tableDupKeys.length,
    costBreakdown: { editPoints: tableBindings.length, syncLinks: 0, couplingPoints: 0 },
    maintenanceCost: costOf(tableBindings.length, 0, 0),
    note: '一处定义、菜单与分发共用；跨源重复由 unifyBindings 收敛为每键一次注册。',
  };

  const strategies = [inlineMenu, dualWrite, authoritativeTable];
  const ranking = [...strategies]
    .sort((a, b) => (a.unresolvedConflicts - b.unresolvedConflicts) || (a.maintenanceCost - b.maintenanceCost))
    .map((s, i) => ({ rank: i + 1, id: s.id, unresolvedConflicts: s.unresolvedConflicts, maintenanceCost: s.maintenanceCost }));

  // 题目要求对照的两个主方案：内联 vs 独立表（权威形态）
  const primary = [inlineMenu, authoritativeTable]
    .sort((a, b) => (a.unresolvedConflicts - b.unresolvedConflicts) || (a.maintenanceCost - b.maintenanceCost));

  return {
    platform,
    weights: { ...weights },
    strategies,
    ranking,
    primaryRanking: primary.map((s) => s.id),
    recommendation: ranking[0].id,
    recommendedApproach: 'separate-shortcut-table',
    crossSourceDuplicates: crossKeys,
    // 纯函数：同一输入重算两次结果一致（见测试与 demo）
    fingerprint: JSON.stringify({
      platform,
      menu: menuBindings.map((b) => [b.source, b.id, b.key]),
      table: tableBindings.map((b) => [b.source, b.id, b.key]),
      weights,
    }),
  };
}

// ── 单一状态源：菜单启用态与快捷键可触发态都从这里派生 ────────────────────────
// 禁止“菜单灰着但快捷键能按”的矛盾：菜单视图调 isEnabled(id)，分发器也调同一个。
export function createActionState(records = [], initial = {}) {
  const actions = new Map();
  for (const r of records ?? []) {
    const rec = r?.key && r.id ? r : normalizeAction(r, { platform: initial.platform ?? 'linux' }).record;
    if (rec?.id) actions.set(rec.id, rec);
  }
  const overrides = new Map();
  const ctx = {
    focused: initial.focused !== false, // 窗口是否在前台
    documentOpen: initial.documentOpen !== false,
    ...(initial.context ?? {}),
  };
  const canDo = typeof initial.canDo === 'function' ? initial.canDo : null;

  return {
    platform: initial.platform ?? 'linux',
    actions,
    context: ctx,
    has: (id) => actions.has(id),
    setFocused(focused) { ctx.focused = !!focused; return this; },
    setDocumentOpen(open) { ctx.documentOpen = !!open; return this; },
    patchContext(patch = {}) { Object.assign(ctx, patch); return this; },
    // 显式覆盖（对应 applyEnabled 的批量结果/运行时禁用）
    setEnabled(id, enabled) { overrides.set(id, !!enabled); return this; },
    clearOverride(id) { overrides.delete(id); return this; },
    isEnabled(id) {
      if (!actions.has(id)) return false;
      if (overrides.has(id)) return overrides.get(id);
      const action = actions.get(id);
      if (canDo) return !!canDo(action, ctx);
      return action.enabled !== false;
    },
    // 统一判定：菜单与分发共用
    derive(id) {
      if (!actions.has(id)) return { enabled: false, reason: 'unknown-action' };
      return this.isEnabled(id) ? { enabled: true, reason: 'ok' } : { enabled: false, reason: 'disabled' };
    },
    snapshot() {
      const enabled = {};
      for (const id of actions.keys()) enabled[id] = this.isEnabled(id);
      return { focused: ctx.focused, documentOpen: ctx.documentOpen, enabled };
    },
  };
}

// ── 统一快捷键系统：权威表 + 单一状态源 + 焦点门 + 确定性重放 ─────────────────
export function createShortcutSystem(options = {}) {
  const {
    actions = [],
    platform = 'linux',
    focused = true,
    documentOpen = true,
    canDo = null,
    occupied = [],
    reserved = [],
  } = options;

  const table = createBindingTable(actions, { platform });
  const state = options.state ?? createActionState(table.list(), { platform, focused, documentOpen, canDo });
  const capacity = capacityReport(occupied, { platform, reserved });
  const callLog = [];

  function dispatchKey(key, event = null) {
    const id = table.idOfKey(key);
    if (!id) return { fired: false, reason: 'unbound', key };
    const action = table.get(id);
    const gate = state.derive(id);
    if (!gate.enabled) {
      return { fired: false, reason: 'disabled', id, key, scope: action.scope };
    }
    // 焦点判定只门控应用内快捷键：后台窗口不投递/不触发，避免打断其它应用；
    // global 作用域是系统级注册，本来就随处可用，且只允许 safe 动作。
    if (action.scope === SCOPE_APP && state.context.focused === false) {
      return { fired: false, reason: 'not-focused', id, key, scope: SCOPE_APP };
    }
    if (typeof action.handler === 'function') {
      action.handler({ id, key, event, scope: action.scope, context: { ...state.context } });
    }
    callLog.push(id);
    return { fired: true, id, key, scope: action.scope };
  }

  function runItem(item) {
    if (typeof item === 'string') return dispatchKey(platformCanonical(item, platform));
    if (item && typeof item === 'object' && item.event) return dispatchKey(keyEventToAccelerator(item.event, platform), item.event);
    if (item && typeof item === 'object' && ('ctrlKey' in item || 'metaKey' in item || 'key' in item)) {
      return dispatchKey(keyEventToAccelerator(item, platform), item);
    }
    return { fired: false, reason: 'bad-sequence-item' };
  }

  return {
    platform,
    table,
    state,
    capacity,
    callLog,
    setFocused(f) { state.setFocused(f); return this; },
    setDocumentOpen(open) { state.setDocumentOpen(open); return this; },
    trigger(accel) { return runItem(accel); },
    handleKeyEvent(event) { return runItem(event); },
    // 按键序列重放：返回逐事件响应与调用日志；响应本身是纯判定，
    // 同一序列重放任意次、或在两个同构系统上重放，响应序列 deepEqual。
    replay(sequence = []) {
      const responses = sequence.map(runItem);
      return { responses, calls: [...callLog] };
    },
    resetLog() { callLog.length = 0; },
  };
}
