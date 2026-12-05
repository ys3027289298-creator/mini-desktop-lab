
// 标尺：像素换算、吸附、测量、单位
export function convert(px, dpi, { unit = 'mm' } = {}) {
  if (!(dpi > 0)) return { value: 0, unit, reason: 'bad_dpi' };
  const inches = px / dpi;
  if (unit === 'mm') return { value: inches * 25.4, unit };
  if (unit === 'cm') return { value: inches * 2.54, unit };
  if (unit === 'in') return { value: inches, unit };
  if (unit === 'pt') return { value: inches * 72, unit };
  return { value: px, unit: 'px' };
}

// 刻度：按缩放级别决定标注的间隔，太密看不清
export function ticks(zoom, { base = 10, minGapPx = 40 } = {}) {
  let step = base;
  while (step * zoom < minGapPx) step *= 2;
  return { step, gapPx: step * zoom };
}

// 吸附：靠近整刻度时对齐，否则保持
export function snap(value, step, { tolerance = 0.4 } = {}) {
  const nearest = Math.round(value / step) * step;
  return Math.abs(value - nearest) <= step * tolerance
    ? { value: nearest, snapped: true }
    : { value, snapped: false };
}

// 测量：两点之间的水平与垂直距离，斜向要一起给
export function measure(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return { dx: Math.abs(dx), dy: Math.abs(dy), length: Math.sqrt(dx * dx + dy * dy) };
}
