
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
