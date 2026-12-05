
// 高 DPI：缩放换算、像素对齐、多屏混合、尺寸校验
//
// 线宽对齐与按屏取比例的权威实现分别在 ./line-align.mjs 与 ./scale-policy.mjs，
// 这里保留同名薄封装，老调用点不用改，也保证两处规则不会各算各的。
import { alignLineWidth } from './line-align.mjs';
import { scaleForWindow } from './scale-policy.mjs';

export function toPhysical(logical, scale) {
  if (!(scale > 0)) return logical;
  return Math.round(logical * scale);
}

export function toLogical(physical, scale) {
  if (!(scale > 0)) return physical;
  return physical / scale;
}

// 对齐：线宽在一倍屏是整数，在 1.5 倍屏要落在一个整数物理像素上，否则糊
export function alignLine(width, scale) {
  return alignLineWidth(width, scale);
}

// 多屏：窗口跨两个不同缩放的屏幕时，按窗口中心所在屏幕算，不能全局用一个比例
export function pickScale(windowRect, screens) {
  return scaleForWindow(windowRect, screens).scale;
}

// 校验：缩放换算后尺寸不能为零，否则某些框架会崩
export function safeSize(logical, scale, { min = 1 } = {}) {
  const p = toPhysical(logical, scale);
  return { value: Math.max(min, p), clamped: p < min };
}
