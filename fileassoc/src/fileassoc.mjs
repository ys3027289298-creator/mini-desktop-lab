
// 文件关联与协议唤起：命令行解析、单实例转发、路径安全
export function parseArgs(argv) {
  const out = { flags: {}, positional: [], files: [] };
  for (const a of argv ?? []) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      out.flags[k] = v === undefined ? true : v;
    } else if (/^[a-z]+:\/\//i.test(a)) {
      (out.urls ??= []).push(a);
    } else if (a.includes('.') || a.includes('/') || a.includes('\\')) {
      out.files.push(a);
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

// 二次启动时把参数转给已存在的实例
export function createSingleInstance() {
  let primary = null;
  const queued = [];
  return {
    claim(id) {
      if (primary !== null && primary !== id) return { primary: false, forwardTo: primary };
      primary = id;
      return { primary: true };
    },
    forward(argv) { if (primary !== null) queued.push(argv); return queued.length; },
    drain() { const q = queued.splice(0); return q; },
    get owner() { return primary; },
  };
}

// 打开文件前做路径穿越检查
export function safePath(p, root) {
  if (!p || !root) return null;
  const norm = p.replace(/\\/g, '/');
  if (norm.includes('..')) return null;
  const r = root.replace(/\\/g, '/').replace(/\/$/, '');
  const full = norm.startsWith('/') ? norm : `${r}/${norm}`;
  return full.startsWith(r + '/') ? full : null;
}
