
// 深色主题改造
// 背景：主界面早就用主题变量，但对话框、侧边栏是早期写的，颜色值写死在样式里，
// 切主题时这两块不跟随。这里把改造拆成可测的纯逻辑：抽取覆盖、原生控件、启动时序、
// 可见频率取舍、对比度反例、两套实现的方案排序。

// ---------- 1. 写死颜色抽取与覆盖率 ----------

// 写死的颜色字面量：hex / rgb / rgba。用单词边界挡住 #id、变量名 var(...) 之类的误判
const HEX = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/;
const RGB = /\brgba?\s*\(/;
// 少数颜色关键字也是写死值；inherit/transparent 是语义值，不算
const NAMED = /\b(?:black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|brown)\b/i;

// 一条样式规则里只要出现写死颜色，它就是待改造对象
export function isHardcoded(rule) {
  return HEX.test(rule) || RGB.test(rule) || NAMED.test(rule);
}

// 覆盖率 = 用变量的样式数 / 总样式数。阈值由「可接受的不一致面积」定，低于阈值必有局部不跟随
export function coverage(rules) {
  const total = rules.length;
  if (total === 0) return { total: 0, hardcoded: 0, rate: 1 };
  const hardcoded = rules.filter(isHardcoded).length;
  return { total, hardcoded, rate: (total - hardcoded) / total };
}

// 阈值判定：不一致面积超预算就不放行，返回剩余预算供分批改造排期
export function meetsThreshold(rules, minRate) {
  const { total, hardcoded, rate } = coverage(rules);
  return { ok: rate >= minRate, rate, total, hardcoded, gap: Math.max(0, minRate - rate) };
}

// 单条改造：写死颜色换成变量。token 名按色值稳定生成，同色值复用同一变量，避免一值多名
export function extractToken(rule, prefix = 'c') {
  if (!isHardcoded(rule)) return { changed: false, rule, token: null };
  const token = `--${prefix}-${rule.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)}`;
  return { changed: true, rule: `var(${token})`, token };
}

// 整批改：同色值只建一个变量，返回变量表和改造后的规则
export function extractAll(rules, prefix) {
  const tokens = new Map();
  const out = rules.map((rule) => {
    if (!isHardcoded(rule)) return rule;
    if (!tokens.has(rule)) tokens.set(rule, extractToken(rule, prefix).token);
    return `var(${tokens.get(rule)})`;
  });
  return { rules: out, tokens: Object.fromEntries(tokens) };
}

// ---------- 2. 原生控件：按系统提供的主题接口分支，不按版本号 ----------

// 每个平台告诉系统「本窗口用深色」的接口不同；判断依据是运行时能调到哪个接口（能力探测），
// 而不是 OS 版本号——同一版本也可能裁掉了接口。标题栏、滚动条都不读网页样式，必须显式声明
export function nativeThemeCall(platform, mode, apis = {}) {
  const table = {
    win32: { prop: 'usesDarkMode', arg: mode === 'dark' },
    darwin: { prop: 'appearance', arg: mode === 'dark' ? 'NSAppearanceNameDarkAqua' : 'NSAppearanceNameAqua' },
    linux: { prop: 'gtkThemePreferDark', arg: mode === 'dark' },
  };
  const spec = table[platform];
  if (!spec) return { ok: false, reason: 'unknown-platform', call: null };
  const supported = apis[spec.prop];
  if (typeof supported !== 'function') return { ok: false, reason: 'interface-missing', call: null };
  return { ok: true, call: { api: spec.prop, args: [spec.arg] } };
}

// 滚动条走 CSS color-scheme：网页样式管不到原生滚动条，只有这个属性能让它跟随
export function scrollbarScheme(mode) {
  return { property: 'color-scheme', value: mode === 'dark' ? 'dark' : 'light' };
}

// ---------- 3. 启动时序：主题必须在首帧渲染之前确定 ----------

// 先渲染后读配置：默认主题画一帧再切，用户看到闪一下（FOUC）。返回每步的阶段，供定位
export function planBoot(steps) {
  const read = steps.findIndex((s) => /read.*(config|setting)|load.*(config|setting)/i.test(s));
  const frame = steps.findIndex((s) => /render|first.?frame|paint/i.test(s));
  const flash = read >= 0 && frame >= 0 && read > frame;
  return { ordered: steps, configReadAt: read, firstFrameAt: frame, flashRisk: flash };
}

// 把读配置挪到首帧之前；没有读配置步骤说明主题根本没持久化，直接判失败而不是默默重排
export function reorderBeforeFirstFrame(steps) {
  const readStep = steps.find((s) => /read.*(config|setting)|load.*(config|setting)/i.test(s));
  if (!readStep) return { ok: false, reason: 'no-config-read', steps };
  const frameStep = steps.find((s) => /render|first.?frame|paint/i.test(s));
  const readAt = steps.indexOf(readStep);
  const rest = steps.filter((_, i) => i !== readAt);
  // 插到帧步骤原来的位置；没有帧步骤就放到末尾
  const at = frameStep ? rest.indexOf(frameStep) : rest.length;
  return { ok: true, steps: [...rest.slice(0, at), readStep, ...rest.slice(at)] };
}

// 判定主题确定时机是否达标：主题阶段必须早于或等于首帧阶段
export function themeReadyBeforePaint(themePhase, firstFramePhase) {
  return themePhase <= firstFramePhase;
}

// ---------- 4. 取舍：按界面可见频率定改造优先级，不全改也不裸奔 ----------

// 全量变量化一致但成本高；只改关键界面快但留下不一致。按可见频率（每天进入次数）排
export function prioritizeSurfaces(surfaces) {
  return [...surfaces].sort(
    (a, b) => (b.visiblePerDay ?? 0) - (a.visiblePerDay ?? 0)
      || (b.area ?? 0) - (a.area ?? 0)
  );
}

// 在改造预算（可接受的不一致面积）内贪心覆盖高频界面；预算外的就是已知的、可接受的不跟随点
export function planByFrequency(surfaces, budget) {
  const chosen = [];
  let spent = 0;
  for (const s of prioritizeSurfaces(surfaces)) {
    if (spent + (s.area ?? 0) <= budget) {
      chosen.push(s.name);
      spent += s.area ?? 0;
    }
  }
  const deferred = surfaces.map((s) => s.name).filter((n) => !chosen.includes(n));
  return { chosen, deferred, spent, remaining: budget - spent };
}

// ---------- 5. 对比度反例：只改主色不改背景，文字会和背景糊在一起 ----------

// 相对亮度（WCAG），入参为 0-255 的 rgb
function channel(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
export function luminance([r, g, b]) {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

// 对比度比值：深色模式下背景变暗，若文字色没跟着换，比值会跌破正文 4.5:1
export function contrastRatio(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

// 一张主题表的体检：逐对检查，返回所有不达标的配对，反例（只改主色）会在这里暴露
export function auditContrasts(pairs, min = 4.5) {
  return pairs
    .map(({ name, fg, bg }) => ({ name, ratio: contrastRatio(fg, bg), pass: contrastRatio(fg, bg) >= min }))
    .filter((r) => !r.pass);
}

// ---------- 6. 两套实现排序：CSS 变量即时切换 vs 双样式表重载切换 ----------

// 各算一次「切换耗时」和「产物体积」，按这两项排序选方案。
// CSS 变量切换只改自定义属性、不重载，耗时接近 0；双样式表要重新拉取解析，切换有明显耗时
export function rankStrategies(options) {
  return [...options].sort((a, b) => a.switchMs - b.switchMs || a.bundleBytes - b.bundleBytes);
}

// ---------- 7. 验收：三个数误差不超过两成；同一主题切两次结果一致 ----------

// 测量值相对目标值的偏差在 20% 内即通过；三个结论（覆盖率、原生设置、确定时机）共用这把尺
export function withinTolerance(measured, target, tolerance = 0.2) {
  if (target === 0) return measured === 0;
  return Math.abs(measured - target) / Math.abs(target) <= tolerance;
}

// 一次主题应用：同样的（配置、模式、当前状态）必须得到同样的结果，不依赖调用次数
export function applyOnce(config, mode, state) {
  return { mode, colors: config.palette[mode], appliedFrom: state?.mode ?? null };
}

// 幂等：同一份配置连切两次，最终颜色必须完全相同，不能逐次漂移
export function switchTwice(config, mode) {
  const first = applyOnce(config, mode, { mode: null });
  const second = applyOnce(config, mode, first);
  return { colors: second.colors, idempotent: JSON.stringify(first.colors) === JSON.stringify(second.colors) };
}
