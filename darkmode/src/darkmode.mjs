
// 深色模式：跟随系统、手动覆盖、对比度、切换
export function resolve(setting, system) {
  if (setting === "light" || setting === "dark") return { mode: setting, source: "manual" };
  return { mode: system ? "dark" : "light", source: "system" };
}

// 对比度：按亮度公式算，两种颜色的对比度低于阈值就不合格
export function luminance(hex) {
  const v = String(hex).replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  return { ratio: Math.round(ratio * 100) / 100, ok: ratio >= 4.5 };
}

// 切换：切换要重新渲染，渲染的耗时由主题的变量数量定出
export function cost(vars) {
  return { ms: vars * 2, heavy: vars > 200 };
}
