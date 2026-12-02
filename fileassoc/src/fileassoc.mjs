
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

// 两种注册方式对照。可达场景数 = 能唤起本应用的入口数；注册项数 = 要在系统里登记的条目。
// 系统协议表：浏览器、邮件、IM、文档里的任意链接都能唤起；
// 文件类型关联：只有文件管理器里双击/拖拽同类型文件一条路
export const REGISTRATION_OPTIONS = [
  {
    id: 'system-protocol',
    label: '注册到系统协议表',
    reach: [
      '浏览器打开协议链接',
      '邮件客户端点链接',
      'IM/聊天工具点链接',
      '文档与网页内嵌链接',
      '运行框/命令行唤起',
    ],
    entries: 1,
  },
  {
    id: 'file-type-association',
    label: '应用自己的文件类型关联',
    reach: [
      '文件管理器双击同类型文件',
    ],
    entries: 1,
  },
];

// 选型排序：先按可达场景数降序（能覆盖的入口越多越优先），
// 并列时按注册项数升序（系统登记面越小越易维护、攻击面越小）
export function rankRegistration(options = REGISTRATION_OPTIONS) {
  return options
    .map((o) => ({ ...o, reachCount: o.reach.length }))
    .sort((a, b) => b.reachCount - a.reachCount || a.entries - b.entries);
}

// 给出最终选型与依据，两个指标都写进结论，便于复核误差
export function chooseRegistration(options = REGISTRATION_OPTIONS) {
  const [best, ...rest] = rankRegistration(options);
  return {
    choose: best.id,
    reason: `reach ${best.reachCount} vs ${rest.map((o) => o.reachCount).join('/')}, entries ${best.entries}`,
    ranked: rankRegistration(options).map((o) => ({ id: o.id, reachCount: o.reachCount, entries: o.entries })),
  };
}
