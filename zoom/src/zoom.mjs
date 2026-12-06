
// 缩放：档位吸附、锚点保持、极限夹住、设备像素比
export function snap(scale, steps, { tolerance = 0.02 } = {}) {
  let best = scale, dist = Infinity;
  for (const s of steps) {
    const d = Math.abs(s - scale);
    if (d < dist) { dist = d; best = s; }
  }
  // 加一个小余量，否则 1.5-1.48 这种浮点误差会让容差失效
  return dist <= tolerance + 1e-9 ? best : scale;
}

// 锚点：以鼠标位置为中心缩放，缩放前后该点的内容坐标不变
export function keepAnchor(anchor, content, oldScale, newScale) {
  const cx = (anchor.x - content.offsetX) / oldScale;
  const cy = (anchor.y - content.offsetY) / oldScale;
  return {
    offsetX: anchor.x - cx * newScale,
    offsetY: anchor.y - cy * newScale,
  };
}

// 极限：缩得太小内容不可读，太大内存撑不住，两端都要夹
export function clamp(scale, { min = 0.1, max = 8 } = {}) {
  if (min > max) return min;
  return Math.max(min, Math.min(max, scale));
}

// 像素比：在非整数倍屏幕上要取整到设备像素，否则线会糊
export function snapToDevice(scale, dpr) {
  if (!(dpr > 0)) return scale;
  return Math.round(scale * dpr) / dpr;
}

// 画布缩放和界面缩放是两个独立的值：标尺刻度只跟画布缩放走，
// 读状态时要从画布状态里取画布缩放，不能误用界面缩放
export function readCanvasZoom(canvasState, fallback = 1) {
  const z = canvasState?.zoom;
  return z > 0 ? z : fallback;
}

// 把两者分开返回，任何调用方都不该拿界面缩放去换算标尺
export function splitZoom(canvasState, uiState) {
  return {
    canvasZoom: readCanvasZoom(canvasState),
    uiZoom: uiState?.zoom > 0 ? uiState.zoom : 1,
  };
}

// 给定基准每单位像素数，画布放大两倍时刻度像素间距也翻倍
export function scaledGap(baseGapPerUnit, canvasState) {
  const z = readCanvasZoom(canvasState);
  if (!(baseGapPerUnit > 0)) return 0;
  return baseGapPerUnit * z;
}
