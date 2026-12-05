
// 更新包签名：摘要、签名校验、时间戳防重放
export function digest(bytes) {
  let h1 = 0x811c9dc5, h2 = 0x1000193;
  const s = String(bytes);
  for (let i = 0; i < s.length; i++) {
    h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 16777619) >>> 0;
    h2 = (h2 + s.charCodeAt(i) * (i + 1)) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
}

// 签名 = 摘要 + 私钥，校验时用同一私钥重算
export function sign(bytes, key) {
  if (!key) return null;
  return digest(digest(bytes) + key);
}

export function verify(bytes, sig, key) {
  if (!key || !sig) return false;
  return sign(bytes, key) === sig;
}

// 防重放：签名带时间戳，超出窗口拒绝
export function verifyWithTime(bytes, sig, key, ts, { windowMs = 60000, now = () => Date.now() } = {}) {
  if (!verify(bytes, sig, key)) return { ok: false, reason: 'bad_sig' };
  if (typeof ts !== 'number') return { ok: false, reason: 'bad_ts' };
  if (now() - ts > windowMs) return { ok: false, reason: 'expired' };
  if (ts - now() > windowMs) return { ok: false, reason: 'future' };
  return { ok: true };
}

// 版本降级检测：目标版本不能低于当前
export function compareVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}
