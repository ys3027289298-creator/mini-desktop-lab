
// 命令面板：模糊匹配、打分、最近使用、禁用的不可执行
export function score(query, text) {
  const q = String(query ?? '').toLowerCase();
  const t = String(text ?? '').toLowerCase();
  if (!q) return { ok: true, score: 0 };
  let i = 0, s = 0, lastIdx = -1;
  for (const ch of q) {
    const idx = t.indexOf(ch, i);
    if (idx < 0) return { ok: false, score: 0 };
    // 连续命中加分，落在词首额外加分
    if (idx === lastIdx + 1) s += 8;
    if (idx === 0 || /[\s\-_/]/.test(t[idx - 1])) s += 4;
    s += 1;
    lastIdx = idx; i = idx + 1;
  }
  // 越短的目标越相关
  s += Math.max(0, 20 - t.length);
  return { ok: true, score: s };
}

// 排序：分数高的在前，同分按最近使用
export function rank(commands, query, recency = new Map()) {
  return commands
    .map((c) => ({ ...c, ...score(query, c.title) }))
    .filter((c) => c.ok)
    .sort((a, b) => b.score - a.score || (recency.get(b.id) ?? 0) - (recency.get(a.id) ?? 0));
}

// 可执行：禁用的要显示但不可选，且不能因为排序把它们挤掉
export function executable(cmd) {
  if (cmd.disabled) return { ok: false, reason: cmd.disabledReason ?? 'disabled' };
  if (cmd.when && !cmd.when()) return { ok: false, reason: 'context' };
  return { ok: true };
}

// 分组：同一组内的命令连续显示，组间顺序固定
export function groupByCategory(list, order = []) {
  const m = new Map();
  for (const c of list) {
    const k = c.category ?? 'other';
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(c);
  }
  const keys = [...m.keys()].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
  return keys.map((k) => ({ category: k, items: m.get(k) }));
}
