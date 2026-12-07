
// 放大镜：放大倍率、跟随、边界、冻结
export function zoom(source, target, factor) {
  return { x: target.x - (target.x - source.x) * factor, y: target.y - (target.y - source.y) * factor, factor };
}

// 跟随：放大镜跟着光标走，但要避开光标本身，否则看不清楚
export function follow(cursor, size, viewport, { gap = 20 } = {}) {
  let x = cursor.x + gap, y = cursor.y + gap;
  if (x + size.width > viewport.width) x = cursor.x - size.width - gap;
  if (y + size.height > viewport.height) y = cursor.y - size.height - gap;
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

// 冻结：按住某个键可以冻结画面，方便对比
export function freeze(state, key) {
  if (key === "Space") return { frozen: !state.frozen };
  return { frozen: state.frozen };
}

// 倍率：由设置给，超出上下限要夹住，太大会很糊
export function clampFactor(f, { min = 1.5, max = 10 } = {}) {
  return Math.max(min, Math.min(max, f));
}
