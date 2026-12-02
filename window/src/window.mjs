
// 窗口管理：位置恢复、多窗口去重、边界夹取
// 注意屏幕用的是全局坐标（多显示器时 x/y 不一定从 0 开始）
export function clampToScreen(bounds, screen) {
  const sx = screen.x ?? 0;
  const sy = screen.y ?? 0;
  const w = Math.min(bounds.w, screen.w);
  const h = Math.min(bounds.h, screen.h);
  const x = Math.min(Math.max(sx, bounds.x), sx + Math.max(0, screen.w - w));
  const y = Math.min(Math.max(sy, bounds.y), sy + Math.max(0, screen.h - h));
  return { x, y, w, h };
}

function centerOn(bounds, screen) {
  const w = Math.min(bounds.w, screen.w);
  const h = Math.min(bounds.h, screen.h);
  return {
    x: screen.x + Math.round((screen.w - w) / 2),
    y: screen.y + Math.round((screen.h - h) / 2),
    w,
    h,
  };
}

// 重启后恢复窗口位置：先校验保存的位置是否还落在当前任一显示器内，
// 不在（显示器被拔掉，坐标落入不存在的区域）就回退到主显示器居中，
// 否则窗口会被系统挪到屏幕外，用户看不到也关不掉
export function restoreBounds(saved, screens) {
  if (!saved || !screens?.length) return null;
  for (const s of screens) {
    const overlaps = saved.x < s.x + s.w && saved.x + saved.w > s.x
      && saved.y < s.y + s.h && saved.y + saved.h > s.y;
    if (overlaps) return clampToScreen(saved, s);
  }
  const primary = screens.find((s) => s.primary) ?? screens[0];
  return centerOn(saved, primary);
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
