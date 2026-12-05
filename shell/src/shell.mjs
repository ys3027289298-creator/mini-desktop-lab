
// 系统集成：打开文件、打开链接、显示在文件夹、失败回退
export function action(kind, target, { scheme = null } = {}) {
  if (kind === 'open') return { cmd: 'open', path: target };
  if (kind === 'reveal') return { cmd: 'reveal', path: target };
  if (kind === 'url') {
    if (scheme && !String(target).startsWith(scheme + ':')) return { ok: false, reason: 'bad_scheme' };
    return { cmd: 'browse', url: target };
  }
  return { ok: false, reason: 'unknown_kind' };
}

// 白名单：只允许打开这些协议，否则一个链接就能拉起任意程序
export function allowScheme(url, { allow = ['http', 'https', 'mailto'] } = {}) {
  let s;
  try { s = new URL(url).protocol.replace(':', ''); } catch { return { ok: false, reason: 'bad_url' }; }
  return allow.includes(s) ? { ok: true, scheme: s } : { ok: false, reason: 'scheme_not_allowed', scheme: s };
}

// 回退：系统没有默认程序时要能兜底，而不是静默失败
export function fallback(err) {
  if (err === 'no_handler') return { show: '请选择一个应用打开', action: 'pick_app' };
  if (err === 'not_found') return { show: '文件不存在', action: 'locate' };
  return { show: '打开失败', action: 'retry' };
}

// 路径长度：某些系统对命令行长度有上限
export function tooLong(path, { max = 260 } = {}) {
  return { long: String(path ?? '').length > max, length: String(path ?? '').length };
}
