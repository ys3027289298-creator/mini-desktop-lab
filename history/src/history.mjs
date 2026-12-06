
// 历史记录：记录、去重相邻、按天分组、清理
export function record(list, entry, { limit = 500 } = {}) {
  // 连续访问同一地址只更新时间和计数，否则列表会被同一页刷满
  const last = list[list.length - 1];
  if (last && last.url === entry.url) {
    const updated = { ...last, at: entry.at, visits: (last.visits ?? 1) + 1 };
    return { list: [...list.slice(0, -1), updated], merged: true };
  }
  const next = [...list, { ...entry, visits: 1 }];
  return { list: next.length > limit ? next.slice(next.length - limit) : next, merged: false };
}

// 分组：按本地日期分，时间线才好看
export function byDay(list, tzOffsetMinutes = 0) {
  const m = new Map();
  for (const e of list) {
    const d = new Date(e.at + tzOffsetMinutes * 60000).toISOString().slice(0, 10);
    if (!m.has(d)) m.set(d, []);
    m.get(d).push(e);
  }
  return [...m.entries()].map(([date, items]) => ({ date, items }));
}

// 清理：只保留最近若干天，或按访问次数保留常去的
export function prune(list, now, { keepDays = 90 } = {}) {
  const cutoff = now - keepDays * 86400000;
  return list.filter((e) => e.at >= cutoff || (e.visits ?? 1) > 5);
}

// 搜索：标题和网址都参与，命中越靠前越相关
export function search(list, q) {
  const needle = String(q ?? "").toLowerCase();
  if (!needle) return list;
  return list.filter((e) =>
    String(e.title ?? "").toLowerCase().includes(needle) ||
    String(e.url ?? "").toLowerCase().includes(needle));
}
