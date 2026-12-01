
// 内嵌浏览器：导航拦截、外部链接判断、脚本注入白名单
export function shouldIntercept(url, rules = {}) {
  const { allowPrefixes = [], denyPrefixes = [] } = rules;
  for (const p of denyPrefixes) if (url.startsWith(p)) return 'deny';
  for (const p of allowPrefixes) if (url.startsWith(p)) return 'allow';
  return 'external';
}

// 外链只允许 http/https，其它协议交回系统
export function isExternalProtocol(url) {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(String(url ?? ''));
  if (!m) return false;
  const s = m[1].toLowerCase();
  return s !== 'http' && s !== 'https';
}

// 注入脚本只允许来自白名单的 origin
export function canInject(origin, whitelist = []) {
  try {
    const u = new URL(origin);
    return whitelist.some((w) => {
      const wu = new URL(w);
      return wu.protocol === u.protocol && wu.host === u.host;
    });
  } catch { return false; }
}

// 主域判断：防止 evil-example.com 冒充 example.com
export function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; }
  catch { return false; }
}
