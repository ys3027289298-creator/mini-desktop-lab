
// 多屏与 DPI：坐标换算、跨屏窗口归属、缩放比例
export function toDIP(physical, scaleFactor) {
  if (!(scaleFactor > 0)) return -1;
  return physical / scaleFactor;
}
export function toPhysical(dip, scaleFactor) {
  if (!(scaleFactor > 0)) return -1;
  return Math.round(dip * scaleFactor);
}

// 窗口中心落在哪个屏，就归哪个屏
export function screenOf(window, screens) {
  if (!screens?.length) return null;
  const cx = window.x + window.w / 2;
  const cy = window.y + window.h / 2;
  for (const s of screens) {
    if (cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h) return s;
  }
  return null;
}

// 跨屏拖动的最大可用区域
export function unionRect(screens) {
  if (!screens?.length) return null;
  const x = Math.min(...screens.map((s) => s.x));
  const y = Math.min(...screens.map((s) => s.y));
  const r = Math.max(...screens.map((s) => s.x + s.w));
  const b = Math.max(...screens.map((s) => s.y + s.h));
  return { x, y, w: r - x, h: b - y };
}

// 不同缩放的屏之间拖窗口，尺寸要保持视觉一致
export function transferScale(window, fromScale, toScale) {
  if (!(fromScale > 0) || !(toScale > 0)) return null;
  const k = toScale / fromScale;
  return { ...window, w: Math.round(window.w * k), h: Math.round(window.h * k) };
}
