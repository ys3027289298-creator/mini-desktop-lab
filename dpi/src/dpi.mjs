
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

// 系统显示设置里的 DPI 是逻辑值，不是显示器真实的物理像素密度；
// 除非用户手动校准过，否则系统不知道物理值，逻辑 DPI 只能当默认值
export function physicalDpi(logicalDpi, calibration) {
  if (!(logicalDpi > 0)) return 0;
  if (!calibration || !(calibration.measuredMm > 0) || !(calibration.physicalMm > 0)) {
    return logicalDpi;
  }
  // 屏幕上标称 measuredMm 的一段实际占了 physicalMm，真实密度按比例修正
  return logicalDpi * (calibration.measuredMm / calibration.physicalMm);
}

// 校准误差：图上量到的长度减实物长度，再除以实物长度；负值表示画大了
export function calibrationError(measuredMm, physicalMm) {
  if (!(physicalMm > 0)) return null;
  return (measuredMm - physicalMm) / physicalMm;
}

// 显示可调尺，用户拿实物比对后拖动，对齐时用标称长度和实物长度生成校准记录
export function calibrate(nominalMm, physicalMm, { model, resolution } = {}) {
  if (!(nominalMm > 0) || !(physicalMm > 0) || !model || !resolution) return null;
  return {
    measuredMm: nominalMm,
    physicalMm,
    key: displayKey(model, resolution),
  };
}

// 校准结果按显示器型号加分辨率做键，同型号同分辨率共用一份
export function displayKey(model, resolution) {
  return `${model}|${resolution.width}x${resolution.height}`;
}

// 本机用户校准优先，没有再取随版本下发的默认值，都没有返回 null
export function resolveCalibration(key, userCalibrations, shippedDefaults) {
  return userCalibrations[key] ?? shippedDefaults[key] ?? null;
}
