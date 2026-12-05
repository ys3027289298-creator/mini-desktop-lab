
// 剪贴板：格式协商、大小上限、历史、敏感内容
export function pickFormat(available, wanted) {
  for (const w of wanted) if (available.includes(w)) return { format: w, ok: true };
  return { format: null, ok: false };
}

// 上限：太大的内容不要放进剪贴板，某些系统会卡住
export function acceptable(size, { max = 1048576 } = {}) {
  return { ok: size <= max, max, over: Math.max(0, size - max) };
}

// 历史：去重相邻相同内容，限制条数，最旧的被丢弃
export function push(history, item, { limit = 20 } = {}) {
  if (history[0] && history[0].hash === item.hash) return { history, added: false, reason: 'same_as_top' };
  const h = [item, ...history.filter((x) => x.hash !== item.hash)];
  return { history: h.slice(0, limit), added: true, dropped: h.length > limit ? h[h.length - 1] : null };
}

// 敏感：密码框里的内容不该进历史，也不该同步
export function sensitive(ctx) {
  if (ctx.fromPasswordField) return { block: true, reason: 'password' };
  if (ctx.markedSensitive) return { block: true, reason: 'marked' };
  return { block: false };
}

// 同步：带敏感标记的不跨设备，其余可以
export function syncable(item) {
  return !item.sensitive;
}
