
// 全局快捷键：解析、冲突检测、平台修饰键映射
const MOD_ALIAS = {
  ctrl: 'ctrl', control: 'ctrl',
  cmd: 'meta', command: 'meta', meta: 'meta', super: 'meta', win: 'meta',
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

// 平台差异：mac 用 meta，其它用 ctrl
export function toPlatform(accel, platform = 'linux') {
  const p = parseAccelerator(accel);
  if (!p) return null;
  const mods = p.mods.map((m) => {
    if (platform === 'darwin') return m === 'ctrl' ? 'meta' : m;
    return m === 'meta' ? 'ctrl' : m;
  });
  return { ...p, mods: [...new Set(mods)].sort() };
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

// ────────────────────────────────────────────────────────────────────────────
// 全局快捷键策略层
//
// 两类快捷键是两套机制，必须分清：
//   应用内（scope: 'app'）：窗口聚焦时由页面键盘事件分发，只在本进程内生效，
//                          不走系统注册，冲突概率低。保存（Ctrl+Shift+S）这类
//                          动作就应该归在这里——窗口聚焦时一定能收到按键。
//   全局（scope: 'global'）：经系统原生 API 注册，窗口失焦也生效，与系统和
//                          其它软件共用同一个组合空间，冲突概率高，因此：
//                            1) 注册返回值必须检查，失败要兜底（换组合/提示）；
//                            2) 系统保留组合（如切输入法）直接排除，不反复尝试；
//                            3) 数量受碰撞风险预算约束，尽量少。
// ────────────────────────────────────────────────────────────────────────────

// 碰撞容忍度：1%。线性模型下 n 个全局快捷键“撞上一个”的概率约为 n*p。
export const COLLISION_TOLERANCE = 0.01;

// 系统层面保留、注册必然失败的组合（典型：切换输入法、系统 Shell 热键、
// 安全注意序列）。这些组合在候选阶段就排除，不对它们发起注册、更不重试。
export const DEFAULT_RESERVED_ACCELERATORS = Object.freeze([
  'ctrl+space',       // 切换输入法 / IME 开关（Linux 桌面、Windows 常见配置）
  'meta+space',       // 切换输入源（Super+Space；macOS 的 Ctrl+Space 经平台映射后也是 meta+space）
  'ctrl+alt+delete',  // 系统安全注意序列，任何应用都注册不到
  'meta+l',           // Windows 锁屏
  'meta+r',           // Windows 运行对话框
  'meta+e',           // Windows 资源管理器
  'meta+d',           // Windows 显示桌面
]);

export const RESERVED_REASONS = Object.freeze({
  'ctrl+space': 'input-method-switch',
  'meta+space': 'input-method-switch',
  'ctrl+alt+delete': 'system-security-sequence',
  'meta+l': 'system-shell-lock',
  'meta+r': 'system-shell-run',
  'meta+e': 'system-shell-explorer',
  'meta+d': 'system-shell-desktop',
});

// 归一化组合表：数组 / Set / 可迭代都行。返回 canonical 集合、字典序列表与
// 无法解析的原始条目（便于上层报错）。
export function normalizeAcceleratorTable(table) {
  const set = new Set();
  const invalid = [];
  for (const raw of table ?? []) {
    const c = canonical(raw);
    if (c) set.add(c);
    else invalid.push(String(raw));
  }
  return { set, list: [...set].sort(), invalid };
}

export function isReserved(accel, reserved = DEFAULT_RESERVED_ACCELERATORS) {
  const c = canonical(accel);
  if (!c) return false;
  const set = reserved instanceof Set
    ? reserved
    : new Set(reserved.map((a) => canonical(a)).filter(Boolean));
  return set.has(c);
}

// 全局候选宇宙：主键池 × 非空修饰键子集。裸键会劫持文本输入，不进全局池。
export const DEFAULT_KEY_POOL = Object.freeze([
  ...'abcdefghijklmnopqrstuvwxyz',
  ...'0123456789',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
  'space',
]);

export const DEFAULT_MODIFIER_SETS = Object.freeze([
  ['ctrl'], ['alt'], ['shift'], ['meta'],
  ['ctrl', 'shift'], ['ctrl', 'alt'], ['ctrl', 'meta'],
  ['alt', 'shift'], ['alt', 'meta'], ['shift', 'meta'],
  ['ctrl', 'alt', 'shift'], ['ctrl', 'alt', 'meta'],
  ['ctrl', 'shift', 'meta'], ['alt', 'shift', 'meta'],
  ['ctrl', 'alt', 'shift', 'meta'],
]);

// 枚举候选宇宙：去重后按 canonical 字典序排序，结果可复现。
export function enumerateCombinations({ keys = DEFAULT_KEY_POOL, modifierSets = DEFAULT_MODIFIER_SETS } = {}) {
  const out = new Set();
  for (const key of keys) {
    for (const mods of modifierSets) {
      const c = canonical([...mods, key].join('+'));
      if (c) out.add(c);
    }
  }
  return [...out].sort();
}

// 给定同一份已占用组合表（外加系统保留表），返回候选宇宙中仍可用的组合。
// 纯函数：无随机、无时间、无遍历顺序副作用，同一输入重算任意次结果一致。
export function availableCombinations(occupied, options = {}) {
  const {
    reserved = DEFAULT_RESERVED_ACCELERATORS,
    candidates = enumerateCombinations(),
  } = options;
  const occ = normalizeAcceleratorTable(occupied).set;
  const res = normalizeAcceleratorTable(reserved).set;
  const pool = [...new Set(candidates.map((c) => canonical(c)).filter(Boolean))].sort();
  return pool.filter((c) => !occ.has(c) && !res.has(c)).sort();
}

// 备选排序：同主键优先；尽量保留请求里的修饰键（少删除），其次才新增；
// 新增修饰键里优先 shift/alt/ctrl 这类普通修饰键，meta（Win/Cmd，系统保留
// 重、Linux 平台映射还会并回 ctrl）排最后；键位代价相同时按 canonical
// 字典序兜底。全程确定性，同样输入同样顺序。
const MODIFIER_PREFERENCE = { ctrl: 0, alt: 1, shift: 2, meta: 3 };

function addedPreference(mods, reqMods) {
  return [...mods]
    .filter((m) => !reqMods.has(m))
    .map((m) => MODIFIER_PREFERENCE[m] ?? 9)
    .sort((a, b) => a - b);
}

export function rankFallbacks(requested, candidates, { limit } = {}) {
  const req = parseAccelerator(requested);
  if (!req) return [];
  const reqMods = new Set(req.mods);
  const ranked = [];
  for (const c of candidates) {
    const p = parseAccelerator(c);
    if (!p) continue;
    const mods = new Set(p.mods);
    let removed = 0;
    for (const m of reqMods) if (!mods.has(m)) removed += 1;
    let added = 0;
    for (const m of mods) if (!reqMods.has(m)) added += 1;
    ranked.push({ c, mods, keyMismatch: p.key === req.key ? 0 : 1, removed, added });
  }
  ranked.sort((a, b) => {
    if (a.keyMismatch !== b.keyMismatch) return a.keyMismatch - b.keyMismatch;
    if (a.removed !== b.removed) return a.removed - b.removed;
    if (a.added !== b.added) return a.added - b.added;
    const pa = addedPreference(a.mods, reqMods);
    const pb = addedPreference(b.mods, reqMods);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      const x = pa[i] ?? 9;
      const y = pb[i] ?? 9;
      if (x !== y) return x - y;
    }
    return a.c < b.c ? -1 : a.c > b.c ? 1 : 0;
  });
  const list = ranked.map((r) => r.c);
  return Number.isInteger(limit) ? list.slice(0, limit) : list;
}

export function pickFallback(requested, available) {
  return rankFallbacks(requested, available, { limit: 1 })[0] ?? null;
}

// ── 全局快捷键数量上限：线性碰撞模型反解 ────────────────────────────────────
// 设单个全局快捷键撞上已占用组合表的概率为 p（p ≈ 占用数 / 候选总数）。
// 按题意，n 个全局快捷键“撞上一个”的概率随 n 线性上升：risk ≈ n * p。
// 容忍度 ε = 1%，令 n*p <= ε，反解 n_max = floor(ε / p)。
export function collisionRiskLinear(count, p) {
  return Math.min(1, Math.max(0, count) * p);
}

// 独立事件精确模型 1-(1-p)^n，用来校验线性近似的偏差（ε=1% 时两者差极小）。
export function collisionRiskExact(count, p) {
  return 1 - Math.pow(1 - p, Math.max(0, count));
}

function resolveTolerance(tolerance) {
  const t = tolerance ?? COLLISION_TOLERANCE;
  if (!(t > 0 && t < 1)) throw new RangeError('tolerance 必须在 (0, 1) 之间');
  return t;
}

function resolveP(options) {
  const p = options.collisionProbability ?? options.p;
  if (p === undefined) {
    throw new TypeError('需要 collisionProbability；或改用 budgetGlobalShortcuts 从占用表推算');
  }
  if (!(p >= 0 && p <= 1)) throw new RangeError('collisionProbability 必须在 [0, 1] 之间');
  return p;
}

// 线性模型反解出的全局快捷键数量上限。p=0（无占用）时上限为 Infinity。
export function maxGlobalShortcuts(options = {}) {
  const tolerance = resolveTolerance(options.tolerance);
  const p = resolveP(options);
  if (p === 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor(tolerance / p + 1e-9)); // 1e-9 抵消 0.01/0.01 这类浮点误差
}

// 精确模型反解：n <= ln(1-ε) / ln(1-p)。与线性结果的相对差异远小于两成。
export function maxGlobalShortcutsExact(options = {}) {
  const tolerance = resolveTolerance(options.tolerance);
  const p = resolveP(options);
  if (p === 0) return Number.POSITIVE_INFINITY;
  if (p > tolerance) return 0;
  const n = Math.log1p(-tolerance) / Math.log1p(-p);
  return Math.max(0, Math.floor(n + 1e-9));
}

// 从占用表密度推算完整预算：p = 候选宇宙中落在占用表里的比例，
// 同时给出线性/精确两个上限和在上限处的风险值，便于核对“误差不超过两成”。
export function budgetGlobalShortcuts(options = {}) {
  const tolerance = resolveTolerance(options.tolerance);
  let p;
  let occupiedInPool;
  let candidateCount;
  if (options.collisionProbability !== undefined || options.p !== undefined) {
    p = options.collisionProbability ?? options.p;
    occupiedInPool = options.occupiedCount ?? null;
    candidateCount = options.candidateCount ?? null;
  } else {
    const pool = options.candidates
      ? [...new Set(options.candidates.map((c) => canonical(c)).filter(Boolean))].sort()
      : enumerateCombinations();
    candidateCount = pool.length;
    const occ = normalizeAcceleratorTable(options.occupied ?? []).set;
    occupiedInPool = pool.reduce((n, c) => n + (occ.has(c) ? 1 : 0), 0);
    p = candidateCount ? occupiedInPool / candidateCount : 0;
  }
  const limit = maxGlobalShortcuts({ tolerance, collisionProbability: p });
  const limitExact = maxGlobalShortcutsExact({ tolerance, collisionProbability: p });
  return {
    tolerance,
    collisionProbability: p,
    occupiedInPool,
    candidateCount,
    limit,
    limitExact,
    riskAtLimit: p === 0 ? 0 : collisionRiskLinear(limit, p),
  };
}

// 模拟原生全局注册后端。真实适配器里对应：
//   const ok = globalShortcut.register(toPlatform(accel, platform), handler);
// 本实验室没有 Electron/系统热键 API，用占用表模拟系统与其它软件的占用、保留。
// 后端返回值契约有两种：Electron 风格的 boolean，或 { ok, reason } 对象；
// 调用方 createGlobalRegistrar 必须检查它——这正是本次反馈里漏掉的一步。
export function createTableBackend(options = {}) {
  const occupied = normalizeAcceleratorTable(options.occupied ?? []).set;
  const reserved = normalizeAcceleratorTable(options.reserved ?? DEFAULT_RESERVED_ACCELERATORS).set;
  const failAlways = normalizeAcceleratorTable(options.failAlways ?? []).set;
  const registered = new Map();
  const calls = [];
  return {
    calls,
    registeredKeys: () => [...registered.keys()].sort(),
    register(key, handler) {
      calls.push(key);
      if (failAlways.has(key)) return { ok: false, reason: 'native-error' };
      if (reserved.has(key)) return { ok: false, reason: 'reserved' };
      if (occupied.has(key)) return { ok: false, reason: 'occupied' };
      if (registered.has(key)) return { ok: false, reason: 'conflict' };
      registered.set(key, handler);
      return { ok: true };
    },
    unregister(key) {
      return registered.delete(canonical(key));
    },
    isRegistered(key) {
      return registered.has(canonical(key));
    },
  };
}

function failureReason(result) {
  if (result && typeof result === 'object' && typeof result.reason === 'string') return result.reason;
  return result === false ? 'registration-failed' : 'unknown';
}

// 带返回值检查、保留组合前置排除、确定性备选兜底与数量上限的全局注册器。
export function createGlobalRegistrar(options = {}) {
  const reservedInput = options.reserved ?? DEFAULT_RESERVED_ACCELERATORS;
  const backend = options.backend ?? createTableBackend({
    occupied: options.occupied ?? [],
    reserved: reservedInput,
  });
  const reservedSet = normalizeAcceleratorTable(reservedInput).set;
  const occupiedSet = normalizeAcceleratorTable(options.occupied ?? []).set;
  const onNotice = options.onNotice ?? (() => {});
  const onPromptUser = options.onPromptUser ?? (() => {});
  const enforceLimit = options.enforceLimit ?? true;
  const fallbackLimit = options.fallbackLimit ?? 5;

  const budget = budgetGlobalShortcuts({
    tolerance: options.tolerance,
    collisionProbability: options.collisionProbability,
    occupied: options.occupied ?? [],
    candidates: options.candidates,
  });
  const limit = Number.isFinite(budget.limit) ? budget.limit : Number.POSITIVE_INFINITY;

  const active = new Map(); // canonical key -> { handler, requested }
  const excluded = new Map(); // canonical key -> { reason }
  const notices = [];

  function emit(notice) {
    notices.push(notice);
    try {
      onNotice(notice);
    } catch {
      // 用户回调（弹提示等）异常不能影响注册主流程
    }
  }

  function fallbackCandidates(requested) {
    if (Array.isArray(options.fallbacks)) {
      return options.fallbacks.map((a) => canonical(a)).filter(Boolean);
    }
    const pool = Array.isArray(options.fallbackPool)
      ? options.fallbackPool.map((a) => canonical(a)).filter(Boolean)
      : availableCombinations(occupiedSet, { reserved: reservedSet, candidates: options.candidates });
    return rankFallbacks(requested, pool, { limit: fallbackLimit });
  }

  const registrar = {
    backend,
    budget,
    limit,
    notices,

    // 注册一个全局快捷键。永远返回结构化结果：成功给 key，失败给 reason，
    // 不存在“没检查返回值就以为注册上了”的状态。
    register(accel, handler) {
      const c = canonical(accel);
      if (!c) return { ok: false, reason: 'invalid' };
      if (typeof handler !== 'function') return { ok: false, reason: 'no-handler' };
      if (active.has(c)) return { ok: false, reason: 'conflict', existing: active.get(c) };

      // 1) 系统保留组合：候选阶段直接排除，一次原生注册调用都不发。
      if (reservedSet.has(c) || excluded.get(c)?.reason === 'reserved') {
        excluded.set(c, { reason: 'reserved' });
        const message = `快捷键 ${c} 被系统保留（例如切换输入法），注册不会成功，已直接排除，请改用其它组合。`;
        emit({ type: 'reserved-excluded', key: c, reason: 'reserved', message });
        return { ok: false, reason: 'reserved', reserved: true, key: c, tried: [], message };
      }

      // 2) 数量上限：线性碰撞风险预算。超限的新全局动作直接拒绝，
      //    并引导把该动作改为应用内快捷键（应用内不占全局额度）。
      if (enforceLimit && active.size >= limit) {
        return {
          ok: false,
          reason: 'global-limit',
          limit,
          activeCount: active.size,
          message: `全局快捷键数量已达上限 ${limit}（相撞容忍度 ${Math.round(budget.tolerance * 100)}%）；请把该动作改为应用内快捷键或精简现有全局项。`,
        };
      }

      // 3) 首选组合 + 确定性备选；每个组合只注册一次，严格检查返回值。
      const order = [c, ...fallbackCandidates(c).filter((k) => k !== c)];
      const tried = [];
      let firstFailure = null;
      let lastFailure = null;
      for (const cand of order) {
        if (active.has(cand)) continue;
        if (reservedSet.has(cand)) {
          excluded.set(cand, { reason: 'reserved' });
          continue;
        }
        let result;
        try {
          result = backend.register(cand, handler);
        } catch (err) {
          result = { ok: false, reason: 'backend-threw', error: err?.message ?? String(err) };
        }
        tried.push(cand);

        const ok = result === true || (result && result.ok === true);
        if (ok) {
          active.set(cand, { handler, requested: c });
          if (cand !== c) {
            const message = `全局快捷键 ${c} 注册失败（${firstFailure ?? 'registration-failed'}），已自动改用 ${cand}；若不合适可在设置中重新绑定。`;
            emit({ type: 'rebound', requested: c, key: cand, reason: firstFailure, tried, message });
            return { ok: true, rebound: true, requested: c, key: cand, reason: 'rebound', tried };
          }
          return { ok: true, key: c, tried };
        }

        const reason = failureReason(result);
        lastFailure = reason;
        if (!firstFailure) firstFailure = reason;
        if (reason === 'reserved') {
          // 后端告知的系统保留组合：学进排除表，以后不再尝试。
          reservedSet.add(cand);
          excluded.set(cand, { reason: 'reserved', source: 'backend' });
        } else if (reason === 'occupied') {
          occupiedSet.add(cand); // 让后续兜底排序用上最新占用快照
        }
        // 不对同一组合反复注册：直接进入下一个候选。
      }

      // 4a) 请求的首选组合被认定为系统保留（静态名单命中，或后端明确回报
      //     reserved）：它本身注册无望且已进排除表，直接按 reserved 结论返回，
      //     上层据此提示用户换键，而不是当成普通冲突反复尝试。
      if (excluded.get(c)?.reason === 'reserved') {
        const message = `快捷键 ${c} 被系统保留（例如切换输入法），注册不会成功，已将其排除，请改用其它组合。`;
        emit({ type: 'reserved-excluded', key: c, reason: 'reserved', tried, message });
        return { ok: false, reason: 'reserved', reserved: true, key: c, tried, message };
      }

      // 4b) 首选与所有备选都失败：不假装成功，回调 UI 提示用户手动改键。
      const prompt = {
        type: 'rebind-needed',
        requested: c,
        tried,
        reason: 'all-candidates-failed',
        lastFailure,
        message: `${c} 及其备选组合均注册失败（最后原因：${lastFailure}），请在设置中重新绑定全局快捷键。`,
      };
      emit(prompt);
      try {
        onPromptUser(prompt);
      } catch {
        // 提示回调失败不改变注册结论
      }
      return { ok: false, reason: 'unavailable', requested: c, tried, lastFailure, prompt };
    },

    unregister(accel) {
      const c = canonical(accel);
      if (!c || !active.has(c)) return false;
      active.delete(c);
      try {
        backend.unregister?.(c);
      } catch {
        // 后端注销失败不影响本地状态
      }
      return true;
    },

    // 模拟系统把全局热键事件派发回来（真实实现由原生回调调用）。
    trigger(accel) {
      const c = canonical(accel);
      const entry = c && active.get(c);
      if (!entry) return { fired: false };
      entry.handler();
      return { fired: true, key: c };
    },

    has(accel) {
      return active.has(canonical(accel));
    },
    list() {
      return [...active.keys()].sort();
    },
    excludedList() {
      return [...excluded.entries()]
        .map(([key, v]) => ({ key, ...v }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },
    noticesList() {
      return [...notices];
    },
  };
  return registrar;
}

// 把窗口键盘事件（DOM 风格：{ key, ctrlKey, shiftKey, altKey, metaKey }）
// 归一化成 canonical 组合，只服务于应用内分发。
export function keyEventToAccelerator(event) {
  if (!event || typeof event !== 'object') return null;
  let key = typeof event.key === 'string' ? event.key : '';
  if (key === ' ') key = 'space'; // 空格键的 event.key 是 ' '
  if (!key) return null;
  const mods = [];
  if (event.ctrlKey || event.controlKey) mods.push('ctrl');
  if (event.altKey) mods.push('alt');
  if (event.shiftKey) mods.push('shift');
  if (event.metaKey) mods.push('meta');
  return canonical([...mods, key].join('+'));
}

// 统一入口：把应用内注册表与全局注册器收在一个管理器里。
// 调用方按动作性质声明 scope：保存等窗口内动作走 'app'；需要失焦响应的
// 极少数动作（显示/隐藏窗口、快速唤起）才走 'global'。
export function createShortcutManager(options = {}) {
  const app = createRegistry();
  const global = createGlobalRegistrar(options);
  return {
    app,
    global,
    register(spec = {}) {
      const { accel, handler, scope = 'app' } = spec;
      if (scope === 'app') {
        return { ...app.register(accel, handler), scope: 'app' };
      }
      if (scope === 'global') {
        return { ...global.register(accel, handler), scope: 'global' };
      }
      return { ok: false, reason: 'invalid-scope', scope };
    },
    unregister(accel, scope = 'app') {
      return scope === 'global' ? global.unregister(accel) : app.unregister(accel);
    },
    // 窗口聚焦时收到的键盘事件只分发到应用内注册表；
    // 全局热键由系统事件经 global.trigger 进入，两条链路互不混用。
    handleKeyEvent(event) {
      const c = keyEventToAccelerator(event);
      if (!c) return { fired: false };
      return app.trigger(c);
    },
    trigger(accel, { scope = 'app' } = {}) {
      return scope === 'global' ? global.trigger(accel) : app.trigger(accel);
    },
    list(scope = 'app') {
      return scope === 'global' ? global.list() : app.list();
    },
  };
}
