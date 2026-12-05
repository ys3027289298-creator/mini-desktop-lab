
// 进程沙箱：能力白名单、路径授权、参数校验、越权检测
export function createPolicy({ allow = [], deny = [] } = {}) {
  const allowed = new Set(allow);
  const denied = new Set(deny);
  return {
    check(cap) {
      if (denied.has(cap)) return { ok: false, reason: 'denied' };
      if (allowed.size && !allowed.has(cap)) return { ok: false, reason: 'not_allowed' };
      return { ok: true };
    },
    // 路径必须落在授权根内，且不能有 ..
    checkPath(cap, p, roots = []) {
      const c = this.check(cap);
      if (!c.ok) return c;
      if (!p || p.includes('..')) return { ok: false, reason: 'bad_path' };
      const norm = p.replace(/\\/g, '/');
      const inRoot = roots.some((r) => norm === r || norm.startsWith(r.replace(/\/$/, '') + '/'));
      return inRoot ? { ok: true } : { ok: false, reason: 'outside_root' };
    },
    grant(cap) { denied.delete(cap); allowed.add(cap); return true; },
    revoke(cap) { allowed.delete(cap); denied.add(cap); return true; },
  };
}

// 参数类型校验：沙箱边界上不能信任何输入
export function checkArgs(spec, args) {
  const errors = [];
  for (const [k, t] of Object.entries(spec)) {
    const v = args?.[k];
    if (v === undefined) continue;
    if (t === 'string' && typeof v !== 'string') errors.push(k);
    if (t === 'number' && typeof v !== 'number') errors.push(k);
    if (t === 'boolean' && typeof v !== 'boolean') errors.push(k);
  }
  return { ok: errors.length === 0, bad: errors };
}
