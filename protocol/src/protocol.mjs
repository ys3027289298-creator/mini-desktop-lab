
// 自定义协议：注册、URL 解析、单实例转发、安全校验
export function parseProtocolUrl(url) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(String(url ?? ''));
  if (!m) return null;
  const params = {};
  if (m[4]) {
    for (const kv of m[4].split('&')) {
      if (!kv) continue;
      const i = kv.indexOf('=');
      const k = decodeURIComponent(i < 0 ? kv : kv.slice(0, i));
      const v = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1));
      params[k] = v;
    }
  }
  return { scheme: m[1].toLowerCase(), host: m[2], path: m[3] || '/', params };
}

// 只接受自己的 scheme，别人的要交回系统
export function ownedBy(url, scheme) {
  const p = parseProtocolUrl(url);
  if (!p) return false;
  return p.scheme === scheme.toLowerCase();
}

// 参数白名单：不认识的参数要丢掉，避免被塞入非法指令
export function sanitizeParams(params, allow) {
  const out = {};
  for (const k of allow) if (params?.[k] !== undefined) out[k] = params[k];
  return out;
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
    get owner() { return owner; },
  };
}
