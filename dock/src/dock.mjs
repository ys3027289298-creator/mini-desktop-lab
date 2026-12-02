
// 任务栏/程序坞：进度条、徽标、跳转列表、缩略图
export function taskbarProgress(done, total, state = 'normal') {
  if (state === 'indeterminate') return { state: 'indeterminate', value: 0 };
  if (state === 'paused' || state === 'error') return { state, value: 0 };
  if (total <= 0) return { state: 'none', value: 0 };
  return { state: 'normal', value: Math.min(1, done / total) };
}

// 徽标：值为 0 要清除徽标，不能显示 0
export function badge(n) {
  if (!n || n <= 0) return { clear: true };
  return { clear: false, count: n, text: n > 99 ? '99+' : String(n) };
}

// 跳转列表：最近文件最多 10 条，超了从最旧删
export function recentItems(items, { max = 10 } = {}) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (seen.has(it.path)) continue;
    seen.add(it.path);
    out.push(it);
    if (out.length >= max) break;
  }
  return out;
}

// 缩略图：窗口最小化时也要能刷新，否则显示旧画面
export function shouldRefreshThumb(visible, lastPaintAt, now, { staleMs = 1000 } = {}) {
  if (visible) return false;
  return now - lastPaintAt > staleMs;
}
