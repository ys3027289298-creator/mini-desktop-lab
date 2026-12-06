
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

// 图纸单位从图纸元数据读，元数据缺失才用用户习惯的默认值；两者是两回事
export function resolveUnit(drawing, userDefault = 'mm') {
  const unit = drawing?.metadata?.unit;
  return unit === 'mm' || unit === 'in' ? unit : userDefault;
}

// 每毫米像素数必须用校准后的物理 DPI，系统的逻辑 DPI 会让标尺整体偏大或偏小
export function pxPerMm(physicalDpi) {
  if (!(physicalDpi > 0)) return 0;
  return physicalDpi / 25.4;
}

// 标尺密度跟着画布缩放走；画布缩放和界面缩放是两个独立的值，界面缩放不能掺进来
export function rulerDensity(pxPerUnit, canvasZoom, uiZoom) {
  if (!(pxPerUnit > 0) || !(canvasZoom > 0)) return 0;
  void uiZoom; // 界面缩放只作用于控件外观，与标尺的物理比例无关
  return pxPerUnit * canvasZoom;
}

// 刻度间隔按 1-2-5 序列随缩放自适应，保证屏幕上的间隔不小于最小可辨距离；
// 缩得很小时画太多刻度会糊成一片
const TICK_SERIES = [1, 2, 5];
export function tickStep(pxPerUnit, { minGapPx = 40 } = {}) {
  if (!(pxPerUnit > 0)) return 0;
  let decade = 1;
  while (decade * 10 * pxPerUnit < minGapPx) decade *= 10;
  for (const m of TICK_SERIES) {
    const step = decade * m;
    if (step * pxPerUnit >= minGapPx) return step;
  }
  return decade * 10;
}

// 图纸单位与用户默认单位不一致时界面要明确标出，避免混用误读
export function unitLabel(drawing, userDefault = 'mm') {
  const unit = resolveUnit(drawing, userDefault);
  return unit === userDefault ? unit : `${unit}（图纸单位，默认 ${userDefault}）`;
}
