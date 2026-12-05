
// 分屏：比例存储、比例上下限、单栏断点、跨屏 DPI 换算、布局持久化
//
// 三个结论（与事故对应）：
// 1. 持久化存「分割比例」而不是「左栏像素」：left = total × ratio。
//    窗口从 W1 缩到 W2 时比例不变，右栏只按比例让出空间，不会被压到负值。
// 2. 比例必须有上下限：minRatio = iconWidth / total（左栏至少放得下一个图标），
//    maxRatio = 1 - minRight / total（右栏至少留最小宽度）。
//    没有下限时拖到最左会把比例存成 0，窗口再放大也回不来。
// 3. 多屏按「所在屏的缩放比」换算：比例存法天然与缩放无关；
//    万一只存了像素，则 newLeft = savedLeft × savedScale / currentScale。

// 左栏最小宽度 = 一个图标位。32 逻辑像素 = 24px 图标 + 左右各 4px 内边距，
// 取桌面端最大常用图标档，保证 16/24/32 三档图标都能放下。
export const DEFAULT_ICON_WIDTH = 32;
// 右栏最小宽度（内容区）。低于它内容开始裁切，再低于两栏最小宽度之和就切单栏。
export const DEFAULT_MIN_RIGHT = 200;
// 图标档位（16/24/32），下限取最大档，保证三档都能放得下。
export const ICON_SIZE_TIERS = [16, 24, 32];
// 布局预设：只能在这几个档位间切换，不允许自由拖动（对照方案）。
export const PRESETS = [0.25, 0.5, 0.75];

function optionsOf({ iconWidth = DEFAULT_ICON_WIDTH, minRight = DEFAULT_MIN_RIGHT } = {}) {
  const safeIcon = Number.isFinite(iconWidth) && iconWidth > 0 ? iconWidth : DEFAULT_ICON_WIDTH;
  const safeRight = Number.isFinite(minRight) && minRight > 0 ? minRight : DEFAULT_MIN_RIGHT;
  return { iconWidth: safeIcon, minRight: safeRight };
}

// 断点：两栏最小宽度之和。窗口宽度低于它，两栏并排放不下，切单栏。
export function breakpoint(opts = {}) {
  const { iconWidth, minRight } = optionsOf(opts);
  return iconWidth + minRight;
}

// 比例上下限：
//   min = iconWidth / total      （左栏至少一个图标）
//   max = 1 - minRight / total   （右栏至少 minRight）
// 窗口小于断点时 min/max 会收敛到同一个值，并标记 single。
export function ratioBounds(total, opts = {}) {
  const { iconWidth, minRight } = optionsOf(opts);
  const bp = iconWidth + minRight;
  if (!(total > 0)) return { min: 0, max: 0, breakpoint: bp, single: true, total: 0 };
  const min = Math.min(1, iconWidth / total);
  const max = Math.max(min, 1 - minRight / total);
  return { min, max, breakpoint: bp, single: total < bp, total };
}

// 把任意比例夹进上下限。非数字按比例下限处理（拖拽中途不产生 NaN）。
export function clampRatio(total, ratio, opts = {}) {
  const b = ratioBounds(total, opts);
  const r = Number.isFinite(ratio) ? ratio : b.min;
  return Math.max(b.min, Math.min(b.max, r));
}

// 自适应布局：返回单栏或两栏。两栏时右栏被压到 minRight 以下则标记 clipped
// （内容已按最小宽度裁切）；到断点以下直接切单栏，隐藏左栏、右栏占满。
export function layout(total, ratio, opts = {}) {
  const { iconWidth, minRight } = optionsOf(opts);
  const b = ratioBounds(total, opts);
  if (!(total > 0)) {
    return { mode: 'single', total: 0, left: 0, right: 0, ratio: 0, hidden: 'left', bounds: b, clipped: false };
  }
  if (b.single) {
    return { mode: 'single', total, left: 0, right: total, ratio: 0, hidden: 'left', bounds: b, clipped: false };
  }
  const raw = Number.isFinite(ratio) ? ratio : b.min;
  const r = Math.max(b.min, Math.min(b.max, raw));
  let left = Math.round(total * r);
  // 像素级再夹一次：取整可能让右栏比 minRight 少 1px
  left = Math.max(iconWidth, Math.min(total - minRight, left));
  const right = total - left;
  // raw 超过上限 = 用户要的右栏比最小宽度还窄，右栏停在最小宽度并开始裁切
  const clipped = raw > b.max + 1e-9;
  return { mode: 'two', total, left, right, ratio: left / total, bounds: b, clipped };
}

// 兼容旧入口：两栏切分。低于断点返回 too_narrow（调用方应改用单栏）。
export function split(total, ratio, opts = {}) {
  const l = layout(total, ratio, opts);
  if (l.mode === 'single') {
    return { ok: false, reason: 'too_narrow', total, mode: 'single', breakpoint: breakpoint(opts), hidden: 'left' };
  }
  return {
    ok: true, mode: 'two', left: l.left, right: l.right, ratio: l.ratio,
    bounds: l.bounds, clipped: l.clipped,
  };
}

// 吸附：拖到接近某个比例时吸附过去。取「最近的」预设，不是第一个命中的。
export function snapRatio(ratio, presets = [0.25, 0.5, 0.75], { tolerance = 0.03 } = {}) {
  let best = null;
  let dist = Infinity;
  for (const p of presets) {
    const d = Math.abs(ratio - p);
    if (d < dist) { dist = d; best = p; }
  }
  return dist <= tolerance + 1e-9 && best !== null
    ? { ratio: best, snapped: true }
    : { ratio, snapped: false };
}

// 持久化：只存比例。窗口大小、所在屏的缩放变了都能按同一比例重算。
// exact=true 时额外存一份像素快照（left + scale），仅用于「同一屏同一缩放」的精确还原。
export function saveLayout(l, { exact = false, scale = 1 } = {}) {
  const out = { version: 1, ratio: l.ratio };
  if (exact) {
    out.left = l.left;
    out.scale = scale;
  }
  return out;
}

// 比例还原：先按当前窗口宽度算像素，再受上下限约束。
// 窗口小于断点时返回单栏，但保留原比例，等窗口变宽后还能恢复。
export function restore(saved, total, opts = {}) {
  if (!saved || typeof saved.ratio !== 'number') {
    const d = layout(total, 0.5, opts);
    return { ...d, restored: false, reason: 'no_saved' };
  }
  const l = layout(total, saved.ratio, opts);
  if (l.mode === 'single') {
    // 关键：单栏状态下不要把比例写成 0，保存的原比例要原样带回去
    return { ...l, ratio: saved.ratio, restored: false, reason: 'too_narrow' };
  }
  return { ...l, restored: true, reason: null };
}

// 跨屏换算：把「保存时屏幕缩放比」下的逻辑像素，换到「当前屏幕缩放比」下的逻辑像素。
// 物理尺寸保持不变：savedLeft × savedScale = newLeft × currentScale，
// 所以 newLeft = savedLeft × savedScale / currentScale。
export function convertLeftPixels(savedLeft, savedScale, currentScale) {
  if (!Number.isFinite(savedLeft)) return 0;
  if (!(savedScale > 0) || !(currentScale > 0)) return savedLeft;
  return Math.round(savedLeft * savedScale / currentScale);
}

// 按纯像素布局（会随窗口缩放漂移）。仅用于对照演示，生产路径用 layout()。
export function layoutFromPixels(total, leftPx, opts = {}) {
  const ratio = total > 0 && Number.isFinite(leftPx) ? leftPx / total : 0;
  return layout(total, ratio, opts);
}

// 统一还原入口：默认优先读比例；preferPixel 时才走精确像素路径（同屏同缩放下
// 逐像素还原），像素记录一律按缩放比换算后再用。
// 返回 source 便于诊断：'ratio' | 'pixel' | 'default'。
export function resolveSaved(saved, total, { currentScale = 1, preferPixel = false, ...opts } = {}) {
  if (!saved) return { ...layout(total, 0.5, opts), source: 'default', restored: false };
  if (preferPixel && typeof saved.left === 'number') {
    const savedScale = typeof saved.scale === 'number' ? saved.scale : currentScale;
    const leftPx = convertLeftPixels(saved.left, savedScale, currentScale);
    const ratio = total > 0 ? leftPx / total : 0;
    const l = layout(total, ratio, opts);
    return { ...l, source: 'pixel', convertedLeft: leftPx, restored: l.mode === 'two' };
  }
  if (typeof saved.ratio === 'number') {
    const l = layout(total, saved.ratio, opts);
    return { ...l, source: 'ratio', restored: l.mode === 'two' };
  }
  if (typeof saved.left === 'number') {
    const savedScale = typeof saved.scale === 'number' ? saved.scale : currentScale;
    const leftPx = convertLeftPixels(saved.left, savedScale, currentScale);
    const ratio = total > 0 ? leftPx / total : 0;
    const l = layout(total, ratio, opts);
    return { ...l, source: 'pixel', convertedLeft: leftPx, restored: l.mode === 'two' };
  }
  return { ...layout(total, 0.5, opts), source: 'default', restored: false };
}

// 同一串缩放与拖拽重放：纯函数、无随机、无时钟，输入相同则输出逐字段相同。
export function replayLayout(steps, opts = {}) {
  return steps.map(({ total, ratio }) => layout(total, ratio, opts));
}

// 布局快照：把一次布局压成与「时间 / 随机 / 调用顺序」无关的稳定键。
// 两次重放要逐字段相同，正确性靠它来核对。
export function layoutSnapshot(l) {
  return {
    mode: l.mode,
    total: l.total,
    left: l.left,
    right: l.right,
    ratio: l.ratio,
    hidden: l.hidden,
    clipped: l.clipped,
  };
}

// 快照键：相同的 (total, ratio, 约束) 永远得到同一个字符串。
export function snapshotKey(total, ratio, opts = {}) {
  return JSON.stringify({ total, ratio, snapshot: layoutSnapshot(layout(total, ratio, opts)) });
}

// 多列：分超过两栏时每栏都要满足最小宽度（沿用旧语义，不在本次分屏修复范围内）。
export function multi(total, count, { min = 200 } = {}) {
  if (count < 1) return { ok: false, reason: 'bad_count' };
  const each = Math.floor(total / count);
  if (each < min) return { ok: false, reason: 'too_narrow', each };
  return { ok: true, each, sizes: Array.from({ length: count }, (_, i) => (i === count - 1 ? total - each * (count - 1) : each)) };
}
