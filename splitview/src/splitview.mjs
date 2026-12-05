
// 分屏：切分比例、最小尺寸、拖拽吸附、布局持久化
export function split(total, ratio, { minLeft = 200, minRight = 200 } = {}) {
  const maxLeft = total - minRight;
  const left = Math.max(minLeft, Math.min(maxLeft, Math.round(total * ratio)));
  if (maxLeft < minLeft) return { ok: false, reason: 'too_narrow', total };
  return { ok: true, left, right: total - left, ratio: left / total };
}

// 吸附：拖到接近某个比例时吸附过去，中间要留滞回避免粘连
export function snapRatio(ratio, presets = [0.25, 0.5, 0.75], { tolerance = 0.03 } = {}) {
  for (const p of presets) if (Math.abs(ratio - p) <= tolerance) return { ratio: p, snapped: true };
  return { ratio, snapped: false };
}

// 持久化：保存的是比例不是像素，窗口大小变了才能还原
export function restore(saved, total, { minLeft = 200, minRight = 200 } = {}) {
  if (!saved || typeof saved.ratio !== 'number') return { ratio: 0.5, restored: false };
  const r = split(total, saved.ratio, { minLeft, minRight });
  if (!r.ok) return { ratio: 0.5, restored: false, reason: r.reason };
  return { ratio: r.ratio, restored: true };
}

// 多列：分超过两栏时每栏都要满足最小宽度
export function multi(total, count, { min = 200 } = {}) {
  if (count < 1) return { ok: false, reason: 'bad_count' };
  const each = Math.floor(total / count);
  if (each < min) return { ok: false, reason: 'too_narrow', each };
  return { ok: true, each, sizes: Array.from({ length: count }, (_, i) => (i === count - 1 ? total - each * (count - 1) : each)) };
}
