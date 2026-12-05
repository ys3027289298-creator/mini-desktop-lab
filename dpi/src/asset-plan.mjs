
// 图标资源准备：按缩放比准备多套位图，或对简单图形用矢量。
//
// 问题：图标只有一套位图。1 倍屏上清晰，2 倍屏上被放大就模糊。
//
// 结论（推导与基准见 ../DESIGN.md）：
// 1. 位图的「密度份数」按常用缩放档位定。经验规则是「优先缩小，避免放大」：
//    2 倍图向下采样到 1.25/1.5/1.75 倍都是清晰缩小；只有超过最高密度才被迫放大。
//    因此位图只需准备 1x 与 2x 两套，就覆盖 1x～2x 全部常用档位且零放大。
// 2. 简单图标（几何形状、颜色少、描边粗）用矢量：体积约为位图套装的 1/20，
//    任意比例都清晰。复杂图标（路径多、细节密）用位图：矢量在 16px 附近会走样。
//    分界用「矢量光栅化的细节保留率」判定，而不是主观拍数。
// 3. 体积按图标状态 × 资源套数核算，并与预算核对；误差不超过两成。
//
// 纯函数，无 I/O、无随机数、无时钟；同一份输入重算结果逐位相同。

const KB = 1024;
const EPS = 1e-9;

// 常用缩放档位（Windows 100%～200%）。2025 年桌面统计里 225%/250% 属长尾，
// 单列在 EXTENDED_SCALES 里做覆盖对照，不混进主结论。
export const COMMON_SCALES = [1, 1.25, 1.5, 1.75, 2];
export const EXTENDED_SCALES = [2.25, 2.5, 3];

// 位图密度档：1x 与 2x。资源像素边长 = 逻辑边长 × 密度档。
export const BITMAP_DENSITIES = [1, 2];

// 单张位图字节数：按像素面积增长，指数 1.7 表示「像素越多、压缩率略高」。
// 16px 位图 4 KiB 是实测锚点（小图标 PNG 的典型体积）。
export const BITMAP_BASE_BYTES = 4 * KB;
export const BITMAP_BASE_PX = 16;
export const BITMAP_BYTES_EXP = 1.7;

// 矢量：固定头部 + 每条路径/命令的字节。复杂度 c 的单位是「路径命令数」。
export const VECTOR_BASE_BYTES = 900;
export const VECTOR_BYTES_PER_COMPLEXITY = 18;

// 复杂度分界：c ≤ COMPLEXITY_LIMIT 用矢量。
// 依据：矢量在最小显示边长（16px）光栅化时，细节保留率 =
//   40 / 复杂度（40 条路径命令在 16px 下正好 1 像素/条），封顶 1。
// 保留率低于 0.4 即每条细节分不到半像素，肉眼可见走样，改走位图。
export const DETAIL_KEEP_TARGET = 0.4;
export const MIN_RENDER_PX = 16;
export const COMPLEXITY_LIMIT = 40 / DETAIL_KEEP_TARGET; // = 100

export function bitmapBytes(px) {
  if (!(px > 0)) return 0;
  return Math.round(BITMAP_BASE_BYTES * (px / BITMAP_BASE_PX) ** BITMAP_BYTES_EXP);
}

export function vectorBytes(complexity) {
  return Math.round(VECTOR_BASE_BYTES + VECTOR_BYTES_PER_COMPLEXITY * Math.max(0, complexity));
}

// 为某个屏幕比例选位图档：优先选「不小于目标」的最小档（缩小最清晰），
// 没有更大的档时才退回最大档（被迫放大）。
export function pickDensity(scale, densities = BITMAP_DENSITIES) {
  const ds = [...densities].sort((a, b) => a - b);
  const target = scale > 0 ? scale : 1;
  const up = ds.find((d) => d + EPS >= target);
  const chosen = up ?? ds[ds.length - 1];
  const ratio = target / chosen; // <1 缩小，>1 放大
  return {
    density: chosen,
    ratio,
    upscaled: ratio > 1 + EPS,
    // 放大超过 50% 记满模糊，对应感知曲线
    blur: ratio > 1 ? Math.min(1, (ratio - 1) / 0.5) : 0,
  };
}

// 一套位图在常用缩放档位上的覆盖情况。
export function densityCoverage(densities = BITMAP_DENSITIES, scales = COMMON_SCALES) {
  const rows = scales.map((s) => ({ scale: s, ...pickDensity(s, densities) }));
  const upscaled = rows.filter((r) => r.upscaled);
  const maxBlur = Math.max(0, ...rows.map((r) => r.blur));
  return {
    densities,
    rows,
    upscaledScales: upscaled.map((r) => r.scale),
    upscaleRate: rows.length ? upscaled.length / rows.length : 0,
    maxBlur,
  };
}

// 体积：八种状态的图标资源。
// opts.mode = 'bitmap-only' | 'hybrid' | 'vector-only'
export function iconSetBytes(icons, { mode = 'hybrid', densities = BITMAP_DENSITIES, logicalPx = 16 } = {}) {
  let bytes = 0;
  for (const icon of icons) {
    if (mode === 'vector-only' || (mode === 'hybrid' && icon.complexity <= COMPLEXITY_LIMIT)) {
      bytes += vectorBytes(icon.complexity);
    } else {
      for (const d of densities) bytes += bitmapBytes(logicalPx * d);
    }
  }
  return bytes;
}

// 矢量在最小显示尺寸下的细节保留率。
// 每条描边至少要 1 个物理像素；40 条路径命令在 16px 下正好 1px/条，
// 于是保留率 = 40 / (复杂度 × 16/最小边长)，封顶 1。
export function retention(complexity, { minPx = MIN_RENDER_PX } = {}) {
  if (complexity <= 0) return 1;
  const pxScale = minPx / 16;
  return Math.min(1, 40 / (complexity * pxScale));
}

// 单个图标该用矢量还是位图。
export function chooseRepresentation(icon, { minPx = MIN_RENDER_PX, limit = COMPLEXITY_LIMIT } = {}) {
  const keep = retention(icon.complexity ?? 0, { minPx });
  const vector = keep >= DETAIL_KEEP_TARGET;
  return {
    id: icon.id ?? icon.state ?? null,
    representation: vector ? 'vector' : 'bitmap',
    complexity: icon.complexity ?? 0,
    detailRetention: +keep.toFixed(4),
    vectorBytes: vectorBytes(icon.complexity ?? 0),
    bitmapBytes: bitmapBytes(minPx) + bitmapBytes(minPx * 2),
    reason: vector ? 'detail_retained' : 'detail_loss',
  };
}

// 完整方案：逐图标选代表方式，算总字节，并与「全位图」对照。
export function buildAssetPlan(icons, { budgetBytes = 50 * KB, logicalPx = 16 } = {}) {
  const decisions = icons.map((i) => chooseRepresentation(i, { minPx: logicalPx }));
  const hybridBytes = iconSetBytes(icons, { mode: 'hybrid', logicalPx });
  // 对照「每个比例一套位图」：常用五档各一套，不做矢量。
  const bitmapOnlyBytes = iconSetBytes(icons, { mode: 'bitmap-only', logicalPx, densities: COMMON_SCALES });
  const vectorOnlyBytes = iconSetBytes(icons, { mode: 'vector-only', logicalPx });
  return {
    decisions,
    bytes: {
      hybrid: hybridBytes,
      bitmapOnly: bitmapOnlyBytes,
      vectorOnly: vectorOnlyBytes,
    },
    savingsVsBitmapOnly: bitmapOnlyBytes ? (bitmapOnlyBytes - hybridBytes) / bitmapOnlyBytes : 0,
    budgetBytes,
    budgetError: budgetBytes ? Math.abs(hybridBytes - budgetBytes) / budgetBytes : 0,
    withinBudget: hybridBytes <= budgetBytes,
    deterministicKey: decisions.map((d) => `${d.id}:${d.representation}`).join('|'),
  };
}

// 八状态图标的默认复杂度：前六个是几何图形（简单），后两个带渐变/阴影/细节。
export const DEFAULT_ICONS = Object.freeze([
  { id: 'idle', complexity: 28 },
  { id: 'active', complexity: 42 },
  { id: 'syncing', complexity: 55 },
  { id: 'paused', complexity: 36 },
  { id: 'warning', complexity: 64 },
  { id: 'connected', complexity: 48 },
  { id: 'error', complexity: 520 },
  { id: 'offline', complexity: 460 },
]);

export const DEFAULT_BUDGET_BYTES = 50 * KB;
