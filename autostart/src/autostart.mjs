
// 开机启动：注册项管理、用户否决、权限差异
export function createAutostart() {
  const entries = new Map();
  const declined = new Set();
  return {
    // 注册开机启动；用户否决过的不再反复询问
    register(name, cmd) {
      if (declined.has(name)) return { ok: false, reason: 'declined' };
      if (!cmd) return { ok: false, reason: 'no_cmd' };
      entries.set(name, { cmd, enabled: true });
      return { ok: true };
    },
    unregister(name) { return entries.delete(name); },
    decline(name) { declined.add(name); entries.delete(name); return true; },
    isDeclined(name) { return declined.has(name); },
    setEnabled(name, v) {
      const e = entries.get(name);
      if (!e) return { ok: false, reason: 'not_found' };
      e.enabled = !!v;
      return { ok: true };
    },
    // 实际生效的清单：只留 enabled 的
    effective() {
      return [...entries.entries()].filter(([, e]) => e.enabled).map(([n, e]) => ({ name: n, cmd: e.cmd }));
    },
    // 系统权限：需要管理员权限的注册方式要提示
    needsElevation(name, platform) {
      if (platform === 'linux') return name.startsWith('system:');
      if (platform === 'win32') return name.startsWith('machine:');
      return false;
    },
  };
}
