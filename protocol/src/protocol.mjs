
// 自定义协议：注册、URL 解析、分段路由、参数白名单、单实例转发、安全校验

// 安全解码：百分号编码可能畸形（截断的 %E4、裸 %），解码绝不能抛异常，
// 失败时保留原值并标记，由调用方决定记日志还是拒绝
export function safeDecode(s) {
  try {
    return { value: decodeURIComponent(s), ok: true };
  } catch {
    return { value: s, ok: false };
  }
}

// 自定义协议：注册、URL 解析、单实例转发、安全校验
export function parseProtocolUrl(url) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(String(url ?? ''));
  if (!m) return null;
  const params = {};
  const decodeErrors = [];
  if (m[4]) {
    for (const kv of m[4].split('&')) {
      if (!kv) continue;
      const i = kv.indexOf('=');
      const rawK = i < 0 ? kv : kv.slice(0, i);
      const rawV = i < 0 ? '' : kv.slice(i + 1);
      const dk = safeDecode(rawK);
      const dv = safeDecode(rawV);
      if (!dk.ok || !dv.ok) decodeErrors.push(dk.value);
      params[dk.value] = dv.value;
    }
  }
  // 纯函数：同一条链接解析任意次结果完全一致（无随机、无外部状态）
  return {
    scheme: m[1].toLowerCase(),
    host: m[2],
    path: m[3] || '/',
    params,
    decodeErrors,
  };
}

// 只接受自己的 scheme，别人的要交回系统
export function ownedBy(url, scheme) {
  const p = parseProtocolUrl(url);
  if (!p) return false;
  return p.scheme === scheme.toLowerCase();
}

// 路径分段：跳转目标由路径段决定，而不是只看 host。
// 旧逻辑只取 host，路径里的文档 id 被整体丢弃，所以永远跳到首页
export function pathSegments(input) {
  const p = typeof input === 'string' ? parseProtocolUrl(input) : input;
  if (!p) return null;
  return p.path.split('/').filter(Boolean);
}

// 分段路由：routes 形如 [{ id, host?, segments:['doc',':id'], action }]，
// 以 ':' 开头的段捕获为变量。按具体度排序后取第一个命中，
// 注册顺序不影响结果，保证同一条链接路由两次结论相同
export function matchRoute(routes, input) {
  const p = typeof input === 'string' ? parseProtocolUrl(input) : input;
  if (!p || !Array.isArray(routes)) return null;
  const segs = pathSegments(p);
  const score = (r) =>
    (r.segments?.length ?? 0) * 2 + (r.segments ?? []).filter((s) => !s.startsWith(':')).length;
  const ranked = routes
    .map((r, i) => ({ r, i, s: score(r) }))
    .sort((a, b) => b.s - a.s || a.i - b.i);
  for (const { r } of ranked) {
    if (r.host && r.host !== p.host) continue;
    const rs = r.segments ?? [];
    if (rs.length !== segs.length) continue;
    const vars = {};
    let ok = true;
    for (let j = 0; j < rs.length; j++) {
      if (rs[j].startsWith(':')) vars[rs[j].slice(1)] = segs[j];
      else if (rs[j] !== segs[j]) { ok = false; break; }
    }
    if (ok) return { id: r.id ?? r.action, action: r.action, vars };
  }
  return null;
}

// 参数白名单：不认识的参数要丢掉，避免被塞入非法指令
export function sanitizeParams(params, allow) {
  const out = {};
  for (const k of allow) if (params?.[k] !== undefined) out[k] = params[k];
  return out;
}

// 白名单分级：键能否进入白名单、按什么强度校验，取决于它是否影响文件或网络访问
//   file    —— 影响本地文件读取，必须校验目录约束
//   network —— 影响对外请求，必须校验目标主机
//   plain   —— 不触达文件/网络，只做格式校验
export function tierOf({ affectsFile = false, affectsNetwork = false } = {}) {
  if (affectsFile) return 'file';
  if (affectsNetwork) return 'network';
  return 'plain';
}

// 目录约束：路径类参数解析后必须落在某个允许目录内，拒绝 '..' 穿越与根外绝对路径
export function withinRoots(p, roots) {
  if (!p || !Array.isArray(roots) || roots.length === 0) return null;
  const norm = String(p).replace(/\\/g, '/');
  if (norm.includes('..')) return null;
  for (const root0 of roots) {
    const root = String(root0).replace(/\\/g, '/').replace(/\/$/, '');
    const full = norm.startsWith('/') ? norm : `${root}/${norm}`;
    if (full === root || full.startsWith(root + '/')) return full;
  }
  return null;
}

// 带校验的白名单过滤。spec 形如：
//   { id:       { tier: 'plain',   pattern: /^\d{1,18}$/ },
//     name:     { tier: 'plain',   pattern: /^[\p{L}\p{N} ._-]{1,128}$/u },
//     file:     { tier: 'file',    roots: ['/data/docs'] },
//     callback: { tier: 'network', allowedHosts: ['docs.example.com'] } }
// 返回接受的参数、被丢弃的键及原因、接受比值 = 接受键数 / 链接中出现的键数。
// 比值 < 1 说明有参数被丢弃，必须记日志，不允许静默忽略
export function validateParams(params, spec, { logger } = {}) {
  const present = Object.keys(params ?? {});
  const clean = {};
  const dropped = [];
  for (const k of present) {
    const rule = spec?.[k];
    if (!rule) {
      dropped.push({ key: k, reason: 'not_whitelisted' });
      continue;
    }
    const v = params[k];
    if (rule.pattern && !rule.pattern.test(v)) {
      dropped.push({ key: k, reason: 'bad_format' });
      continue;
    }
    if (rule.tier === 'file') {
      const full = withinRoots(v, rule.roots ?? []);
      if (!full) {
        dropped.push({ key: k, reason: 'outside_allowed_dir' });
        continue;
      }
      clean[k] = full;
      continue;
    }
    if (rule.tier === 'network') {
      let u;
      try {
        u = new URL(v);
      } catch {
        dropped.push({ key: k, reason: 'bad_url' });
        continue;
      }
      if (!rule.allowedHosts?.includes(u.hostname)) {
        dropped.push({ key: k, reason: 'host_not_allowed' });
        continue;
      }
    }
    if (clean[k] === undefined) clean[k] = v;
  }
  const ratio = present.length === 0 ? 1 : Object.keys(clean).length / present.length;
  if (ratio < 1 && typeof logger?.warn === 'function') {
    logger.warn('protocol_params_dropped', { dropped, ratio });
  }
  return { params: clean, dropped, ratio };
}

// 二次启动时把协议链接转给主实例
export function createRelay() {
  const queue = [];
  let owner = null;
  return {
    claim(id) {
      if (owner && owner !== id) return { ok: false, forwardTo: owner };
      owner = id;
      return { ok: true };
    },
    push(url) {
      if (!owner) return { ok: false, reason: 'no_owner' };
      queue.push(url);
      return { ok: true, queued: queue.length };
    },
    drain() { return queue.splice(0); },
    // 同一条链接被重复转交时只处理一次，顺序保持首次到达顺序
    drainUnique() {
      const seen = new Set();
      const out = [];
      for (const u of queue) {
        if (seen.has(u)) continue;
        seen.add(u);
        out.push(u);
      }
      queue.length = 0;
      return out;
    },
    get owner() { return owner; },
  };
}

// 启动决策：应用已在运行时，新链接必须转交给已有实例，绝不能再开一个窗口。
// 首个实例 claim 成功则自行处理；后续实例 claim 失败，把链接推入 relay 队列
export function handoffOrStart(relay, instanceId, url) {
  const claim = relay.claim(instanceId);
  if (claim.ok) return { mode: 'primary', instance: instanceId, url };
  const pushed = relay.push(url);
  return { mode: 'handoff', instance: instanceId, forwardTo: claim.forwardTo, ...pushed };
}
