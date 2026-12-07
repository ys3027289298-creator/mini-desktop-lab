
// 界面缩放：比例档位、最小可读、跨屏记忆、重置
export function step(current, dir, steps = [1, 1.25, 1.5, 2]) {
  const i = steps.indexOf(current);
  const at = i < 0 ? 0 : i;
  return steps[Math.min(steps.length - 1, Math.max(0, at + dir))];
}

// 可读：缩放后最小字号不能低于阈值，低于就换档
export function readable(base, factor, min = 12) {
  const size = base * factor;
  return { size, ok: size >= min };
}

// 跨屏：每块屏记自己的比例，比例按屏标识存，不按窗口存
export function remember(store, screenId, factor) {
  return { ...store, [screenId]: factor };
}

export function recall(store, screenId, fallback = 1) {
  return store[screenId] ?? fallback;
}

// 重置：重置回一，重置的记录要清掉，否则下次打开还是错的
export function reset(store, screenId) {
  const next = { ...store };
  delete next[screenId];
  return next;
}
