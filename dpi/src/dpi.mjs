
// 高 DPI：缩放换算、像素对齐、多屏混合、尺寸校验
export function toPhysical(logical, scale) {
  if (!(scale > 0)) return logical;
  return Math.round(logical * scale);
}

export function toLogical(physical, scale) {
  if (!(scale > 0)) return physical;
  return physical / scale;
}

// 对齐：线宽在一倍屏是整数，在 1.5 倍屏要落在一个物理像素上，否则糊
export function alignLine(width, scale) {
  const px = toPhysical(width, scale);
  return toLogical(Math.max(1, px), scale);
}

// 多屏：窗口跨两个不同缩放的屏幕时，按所在屏幕算，不能全局用一个比例
export function pickScale(windowRect, screens) {
  const cx = windowRect.x + windowRect.width / 2;
  const cy = windowRect.y + windowRect.height / 2;
  const hit = screens.find((s) => cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height);
  return hit ? hit.scale : (screens[0]?.scale ?? 1);
}

// 校验：缩放换算后尺寸不能为零，否则某些框架会崩
export function safeSize(logical, scale, { min = 1 } = {}) {
  const p = toPhysical(logical, scale);
  return { value: Math.max(min, p), clamped: p < min };
}
