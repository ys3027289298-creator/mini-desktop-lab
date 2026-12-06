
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

// 窗口与某块屏的重叠面积（像素²）；不重叠为 0
export function overlapArea(window, screen) {
  if (!window || !screen) return 0;
  const wx = Number(window.x) || 0;
  const wy = Number(window.y) || 0;
  const ww = Number(window.w) || 0;
  const wh = Number(window.h) || 0;
  const sx = Number(screen.x) || 0;
  const sy = Number(screen.y) || 0;
  const sw = Number(screen.w) || 0;
  const sh = Number(screen.h) || 0;
  const ox = Math.min(wx + ww, sx + sw) - Math.max(wx, sx);
  const oy = Math.min(wy + wh, sy + sh) - Math.max(wy, sy);
  return Math.max(0, ox) * Math.max(0, oy);
}

// 窗口跨多块屏时，按「窗口所占面积最大的那块屏」归属（看板列数按它的宽度算）。
// 与 screenOf 的中心归属不同：窗口大部分面积在 B 屏、中心却压在边界附近时，
// 面积规则给出的才是用户实际主要使用的屏。并列取最先出现的屏（确定性）；
// 完全不重叠时退回中心归属，再不行返回第一块屏。
export function screenByArea(window, screens) {
  if (!screens?.length || !window) return null;
  let best = screens[0];
  let bestArea = -1;
  for (const s of screens) {
    const area = overlapArea(window, s);
    if (area > bestArea) {
      bestArea = area;
      best = s;
    }
  }
  if (bestArea > 0) return best;
  return screenOf(window, screens) ?? best;
}

export const largestOverlapScreen = screenByArea;
export const dominantScreen = screenByArea;
export const screenWithLargestArea = screenByArea;
export const pickScreenByArea = screenByArea;
export const screenForWindow = screenByArea;
