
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

// 任务栏分屏：每块屏的栏只放本屏的窗口。
// 用户看着副屏却在主屏的栏里找窗口，是因为默认把所有窗口都塞进主屏的栏。
// 落在屏与屏空隙里的窗口不能丢，归到主屏。
export function taskbarWindows(windows, screens, { perMonitor = true } = {}) {
  if (!screens?.length) return [];
  const primary = screens[0];
  const byScreen = new Map();
  const bars = screens.map((screen, i) => {
    const bar = { id: screenId(screen, i), screen, windows: [] };
    byScreen.set(screen, bar);
    return bar;
  });
  const primaryBar = bars[0];
  for (const w of windows) {
    if (!perMonitor) { primaryBar.windows.push(w); continue; }
    const s = screenOf(w, screens) ?? primary;
    byScreen.get(s).windows.push(w);
  }
  return bars;
}

// 栏的标识：用屏幕位置作稳定 id，重启后屏幕顺序变了也能对上
export function screenId(screen, index = 0) {
  return `${index}:${screen.x},${screen.y}`;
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
