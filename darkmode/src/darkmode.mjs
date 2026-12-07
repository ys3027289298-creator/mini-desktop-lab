
// 深色模式：跟随系统、手动覆盖、对比度、切换、图片资源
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

// 阈值：正文 4.5，大号字 3，由无障碍规范定出
export const MIN_RATIO = { body: 4.5, large: 3 };

export function contrast(a, b, { large = false, min } = {}) {
  const la = luminance(a), lb = luminance(b);
  const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  const threshold = min ?? (large ? MIN_RATIO.large : MIN_RATIO.body);
  return { ratio: Math.round(ratio * 100) / 100, min: threshold, ok: ratio >= threshold };
}

// 色值：深色是独立设计的一套，不是把浅色取反算出来的。
// 取反会让主色变暗，文字色也跟着变暗，对比度掉到 2:1 左右。
export const PALETTES = {
  light: {
    bg: "#ffffff", surface: "#f3f3f3", border: "#d4d4d4",
    text: "#1a1a1a", textMuted: "#5a5a5a", accent: "#0a5cff",
  },
  dark: {
    bg: "#121212", surface: "#1e1e1e", border: "#3a3a3a",
    text: "#ececec", textMuted: "#a8a8a8", accent: "#7aa7ff",
  },
};

export function palette(mode) {
  return PALETTES[mode === "dark" ? "dark" : "light"];
}

// 校验：一套色值里正文、次要文字、强调色对底的对比度都要达标
export function auditPalette(mode, { accentMin = 3 } = {}) {
  const p = palette(mode);
  const pairs = [
    { name: "text/bg", fg: p.text, bg: p.bg, large: false },
    { name: "text/surface", fg: p.text, bg: p.surface, large: false },
    { name: "muted/bg", fg: p.textMuted, bg: p.bg, large: false },
    { name: "accent/bg", fg: p.accent, bg: p.bg, min: accentMin },
  ];
  const checks = pairs.map((c) => ({ name: c.name, ...contrast(c.fg, c.bg, { large: c.large, min: c.min }) }));
  return { mode: mode === "dark" ? "dark" : "light", ok: checks.every((c) => c.ok), checks };
}

// 切换：渲染耗时和变量数量成正比，单个变量一次重绘
export function cost(vars, { perVarMs = 2 } = {}) {
  return { ms: vars * perVarMs, heavy: vars > 200 };
}

// 分批应用的层次：按视线移动顺序，先容器背景，再表面，最后文字
export const LAYER_ORDER = ["background", "surface", "border", "text"];

function layerRank(layer) {
  const i = LAYER_ORDER.indexOf(layer);
  return i < 0 ? LAYER_ORDER.length : i;
}

// 分批：一次改所有变量会卡住，按层拆成小批，每批只改同层变量
export function planBatches(vars, { batchSize = 25, perVarMs = 2, frameMs = 16 } = {}) {
  if (!(batchSize > 0) || !vars?.length) {
    return { batches: [], totalMs: 0, maxFrameMs: 0, unsplitMs: 0 };
  }
  const groups = new Map();
  for (const v of vars) {
    const layer = v.layer ?? "text";
    if (!groups.has(layer)) groups.set(layer, []);
    groups.get(layer).push(v.name ?? String(v));
  }
  const batches = [];
  for (const layer of [...groups.keys()].sort((a, b) => layerRank(a) - layerRank(b))) {
    const names = groups.get(layer);
    for (let i = 0; i < names.length; i += batchSize) {
      const chunk = names.slice(i, i + batchSize);
      batches.push({ index: batches.length, layer, names: chunk, ms: chunk.length * perVarMs });
    }
  }
  const totalMs = batches.reduce((s, b) => s + b.ms + frameMs, 0);
  const maxFrameMs = Math.max(...batches.map((b) => b.ms));
  return { batches, totalMs, maxFrameMs, unsplitMs: vars.length * perVarMs };
}

// 应用：逐批改变量，批与批之间调用 onFrame 让出一次渲染，避免长任务卡住输入
export function applyBatches(batches, apply, { onFrame } = {}) {
  let applied = 0;
  for (const b of batches) {
    for (const name of b.names) { apply(name, b.layer); applied++; }
    if (onFrame) onFrame(b);
  }
  return { applied, batches: batches.length, frames: onFrame ? batches.length : 0 };
}

// 当前主题：主题值存在客户端配置里，配了 system 才去问系统
export function activeTheme(config = {}, systemDark = false) {
  return resolve(config.theme ?? "system", systemDark).mode;
}

// 图片：两套资源各备一份，按当前主题选用，避免降亮度把暗部压死
export function pickAsset(key, theme, catalog = {}) {
  const mode = theme === "dark" ? "dark" : "light";
  const entry = catalog[key];
  if (!entry) return { ok: false, reason: "missing", key, mode };
  if (!entry[mode]) return { ok: false, reason: `missing_${mode}`, key, mode };
  return { ok: true, key, mode, src: entry[mode] };
}

// 生命周期：框架按固定顺序发出，监听只能挂在窗口创建之后
export const LIFECYCLE = ["app-ready", "window-created", "dom-ready"];

// 系统主题监听：监听器绑在窗口上，重启后旧监听随进程消失，
// 新进程必须在窗口创建之后重新注册，只注册一次会漏掉后续的系统切换。
export function createSystemThemeWatcher({ subscribe, onChange = () => {} } = {}) {
  let off = null;
  let attachedStage = null;
  return {
    attach(stage) {
      if (stage !== "window-created") return { ok: false, reason: "too_early", waitFor: "window-created" };
      if (attachedStage) return { ok: true, already: true };
      off = subscribe ? subscribe((systemDark) => onChange(systemDark)) : null;
      attachedStage = stage;
      return { ok: true, already: false };
    },
    detach() {
      if (off) off();
      off = null;
      attachedStage = null;
      return true;
    },
    get attached() { return Boolean(attachedStage); },
  };
}
