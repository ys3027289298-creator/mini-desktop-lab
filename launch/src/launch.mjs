
// 启动参数：解析、单值多值、协议参数、校验
export function parse(argv) {
  const out = { flags: {}, positional: [] };
  for (const a of argv) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v === undefined) out.flags[k] = true;
      else out.flags[k] = v;
    } else if (a.startsWith('-') && a.length === 2) {
      out.flags[a.slice(1)] = true;
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

// 多值：同一个开关出现多次要收集成数组，而不是后者覆盖前者
export function collect(argv, name) {
  const vals = [];
  for (const a of argv) {
    if (a.startsWith(`--${name}=`)) vals.push(a.slice(name.length + 3));
  }
  return vals;
}

// 协议：从深链里取参数，非法参数要忽略而不是让整个启动失败
export function fromUrl(url) {
  try {
    const u = new URL(url);
    const params = {};
    for (const [k, v] of u.searchParams) params[k] = v;
    return { ok: true, scheme: u.protocol.replace(':', ''), path: u.pathname, params };
  } catch { return { ok: false, params: {} }; }
}

// 校验：需要的参数缺失时要给出明确提示，而不是启动到一半报错
export function validate(flags, required = []) {
  const missing = required.filter((r) => flags[r] === undefined);
  return { ok: missing.length === 0, missing };
}

// 安全：命令行参数可能来自外部（比如浏览器调起的深链），要限制可传的键
export function sanitize(flags, allow) {
  const out = {};
  const rejected = [];
  for (const [k, v] of Object.entries(flags)) {
    if (allow.includes(k)) out[k] = v; else rejected.push(k);
  }
  return { flags: out, rejected };
}
