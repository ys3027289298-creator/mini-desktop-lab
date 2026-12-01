
// 窗口管理：位置恢复、多窗口去重、边界夹取
export function clampToScreen(bounds, screen) {
  const w = Math.min(bounds.w, screen.w);
  const h = Math.min(bounds.h, screen.h);
  const x = Math.min(Math.max(0, bounds.x), Math.max(0, screen.w - w));
  const y = Math.min(Math.max(0, bounds.y), Math.max(0, screen.h - h));
  return { x, y, w, h };
}

// 重启后恢复窗口位置，但要防屏幕数量变了导致窗口跑到屏幕外
export function restoreBounds(saved, screens) {
  if (!saved || !screens?.length) return null;
  for (const s of screens) {
    const overlaps = saved.x < s.x + s.w && saved.x + saved.w > s.x
      && saved.y < s.y + s.h && saved.y + saved.h > s.y;
    if (overlaps) return clampToScreen(saved, s);
  }
  return clampToScreen(saved, screens[0]);
}

// 多窗口：同 key 只允许一个，第二次调用聚焦已存在的
export function createWindowManager() {
  const wins = new Map();
  return {
    open(key, factory) {
      if (wins.has(key)) return { created: false, win: wins.get(key) };
      const w = factory();
      wins.set(key, w);
      return { created: true, win: w };
    },
    close(key) { return wins.delete(key); },
    has(key) { return wins.has(key); },
    count() { return wins.size; },
  };
}
