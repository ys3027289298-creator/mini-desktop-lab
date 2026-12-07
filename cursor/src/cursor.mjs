
// 光标：热点、尺寸、隐藏、缩放
export function hotspot(cursor) {
  const { x = 0, y = 0, width = 1, height = 1 } = cursor;
  return { x: Math.max(0, Math.min(width, x)), y: Math.max(0, Math.min(height, y)) };
}

// 尺寸：光标大小随系统缩放变，但要有上下限，太大挡视线
export function size(base, scale, { min = 16, max = 96 } = {}) {
  return Math.round(Math.max(min, Math.min(max, base * scale)));
}

// 隐藏：全屏播放、输入时隐藏，鼠标静止一段时间也隐藏
export function shouldHide(ctx, idleMs) {
  if (ctx.fullscreenPlayback) return { hide: true, reason: "playback" };
  if (ctx.typing) return { hide: true, reason: "typing" };
  if (idleMs > 3000) return { hide: true, reason: "idle" };
  return { hide: false };
}

// 缩放：缩放之后热点也要跟着缩放，否则点击位置会偏
export function scaleHotspot(h, scale) {
  return { x: Math.round(h.x * scale), y: Math.round(h.y * scale) };
}
