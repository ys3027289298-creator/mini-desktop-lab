
// 线宽对齐：把逻辑线宽对齐到当前屏缩放比下的整数物理像素。
//
// 问题：在 1.5 倍屏上画 1 个逻辑像素的线，物理上是 1.5 像素。
// 非整数物理像素会被抗锯齿摊成相邻两行半灰，肉眼看就是「虚」。
//
// 结论：目标物理线宽 = max(1, round(logicalWidth * scale))，
// 再把目标物理线宽换回逻辑像素：alignedLogical = targetPhysical / scale。
// 对齐的目标值由当前屏（窗口中心所在屏）的缩放比定，不能全局用一个。
//
// 为什么不是 floor：100% 屏上 1.4 逻辑像素的细线若按 floor 会消失成 0，
// 所以下限固定为 1 个物理像素；其余情况 round 比 floor/ceil 都更接近原值。
//
// 纯函数，确定性：同一组输入重算结果逐位相同。

const EPS = 1e-9;

export function toPhysical(logical, scale) {
  if (!(scale > 0)) return Math.round(logical);
  return Math.round(logical * scale);
}

export function toLogical(physical, scale) {
  if (!(scale > 0)) return physical;
  return physical / scale;
}

// 目标物理线宽：至少 1，按四舍五入对齐到整数。
export function targetPhysicalWidth(logicalWidth, scale) {
  if (!(scale > 0)) return Math.max(1, Math.round(logicalWidth));
  if (!(logicalWidth > 0)) return 1;
  return Math.max(1, Math.round(logicalWidth * scale));
}

// 对齐后的逻辑线宽 = 目标物理线宽换回逻辑像素。
export function alignLineWidth(logicalWidth, scale) {
  const px = targetPhysicalWidth(logicalWidth, scale);
  return toLogical(px, scale);
}

// 完整的对齐结果，调用方直接拿 alignedLogical 去画，拿 physical 去核对。
// crisp=false 表示这根线仍然落在半像素上（只在像素网格起点不是整数时发生），
// 调用方需要把绘制起点也吸附到整物理像素。
export function alignLineDetail(logicalWidth, scale, { offset = 0 } = {}) {
  const physical = targetPhysicalWidth(logicalWidth, scale);
  const start = (offset * (scale > 0 ? scale : 1));
  const crisp = Math.abs(start - Math.round(start)) <= EPS;
  return {
    logical: logicalWidth,
    physical,
    alignedLogical: toLogical(physical, scale > 0 ? scale : 1),
    startPhysical: Math.round(start),
    crisp,
  };
}

// 偏差：对齐前后物理宽度的相对误差，越小越接近用户设定的线宽。
export function lineWidthError(logicalWidth, scale) {
  const desired = logicalWidth * scale;
  if (!(desired > 0)) return 0;
  const actual = targetPhysicalWidth(logicalWidth, scale);
  return Math.abs(actual - desired) / desired;
}

// 对照：三种对齐策略在同一批线宽/缩放上的最大与平均相对误差。
// 用于设计文档里的取舍，不参与运行时。
export function compareStrategies(widths, scales) {
  const strategies = {
    raw: (w) => w,                       // 不对齐：直接按逻辑宽度画
    floor: (w, s) => Math.max(1, Math.floor(w * s)) / s,
    ceil: (w, s) => Math.max(1, Math.ceil(w * s)) / s,
    round: (w, s) => alignLineWidth(w, s), // 本模块的结论
  };
  const out = {};
  for (const [name, fn] of Object.entries(strategies)) {
    let max = 0;
    let sum = 0;
    let n = 0;
    let fractional = 0; // 物理宽度非整数的比例（raw 才会高）
    for (const w of widths) {
      for (const s of scales) {
        if (!(w > 0) || !(s > 0)) continue;
        const want = w * s;
        const got = fn(w, s) * s;
        const err = Math.abs(got - want) / want;
        max = Math.max(max, err);
        sum += err;
        n++;
        if (Math.abs(got - Math.round(got)) > EPS) fractional++;
      }
    }
    out[name] = {
      maxError: n ? max : 0,
      meanError: n ? sum / n : 0,
      fractionalRate: n ? fractional / n : 0,
      samples: n,
    };
  }
  return out;
}

// 常见控件线宽（逻辑像素）。1、1.5、2 覆盖边框/分割线/图标描边。
export const COMMON_WIDTHS = [1, 1.5, 2, 2.5, 3];
// Windows 常见缩放档位。
export const COMMON_SCALES = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];

export function roundingBench({ widths = COMMON_WIDTHS, scales = COMMON_SCALES } = {}) {
  const r = compareStrategies(widths, scales);
  r.round.maxError = +r.round.maxError.toFixed(4);
  r.round.meanError = +r.round.meanError.toFixed(4);
  r.floor.maxError = +r.floor.maxError.toFixed(4);
  r.ceil.maxError = +r.ceil.maxError.toFixed(4);
  r.raw.fractionalRate = +r.raw.fractionalRate.toFixed(4);
  return { widths, scales, report: r };
}
