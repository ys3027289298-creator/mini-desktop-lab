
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
