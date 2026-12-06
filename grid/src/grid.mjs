
// 网格布局：列数计算、相对坐标、碰撞检测、重排、行数预算与一屏适配、
// 多屏（按窗口所占面积最大的屏）列数选择、重排触发判定、确定性回放。
//
// 事故链对应：
// 1. 旧存储存的是「当前列数网格下的绝对行列」。窗口变宽 → columns 变大 →
//    同一个绝对坐标的含义变了（第二列的卡可能落到第三列）。
//    修复：持久化相对位置 rx = col / colsOld、rw = span / colsOld，
//    渲染时按当前列数投影 col = floor(rx * colsNew)。题目原式
//    「列号 = 绝对位置 / 列数 取整」对应 columnFromAbsolute()。
// 2. 相对投影后两张卡可能落到同一格 → collides() 检测，resolve() 把后放的往下推。
// 3. 下推后总行数变大、出现滚动条 → fitToRows()/planDashboard() 限制行数：
//    可缩放卡片（图表）先压缩；仍超行则按使用频率从低到高保留。
// 4. 窗口跨多屏 → columnsForWindow() 按「窗口与各屏重叠面积最大」的屏宽算列数。
// 5. 只监听窗口尺寸变化会漏掉跨屏拖动 → relayoutReason() 同时比较列数与主导屏幕。

// ---------- 基础几何 ----------

// 网格列数：按窗口宽度与最小卡宽算；列数随宽度单调，至少 1 列
export function columns(width, { minWidth = 240, gap = 16 } = {}) {
  if (minWidth <= 0) return 1;
  const n = Math.floor((width + gap) / (minWidth + gap));
  return Math.max(1, n);
}

// 行高：按行索引换算位置，索引从 0 开始
export function positionAt(index, cols, { cellHeight = 200, gap = 16 } = {}) {
  const col = index % cols;
  const row = Math.floor(index / cols);
  return { x: col * (cellHeight + gap), y: row * (cellHeight + gap), col, row };
}

// 卡片横向占用格数：默认 span
function colExtent(card) {
  const s = card?.span;
  return Math.max(1, Number.isFinite(Number(s)) ? Number(s) : 1);
}

// 卡片纵向占用格数：允许 rowSpan/rspan 覆盖；缺省与横向 span 相同（旧语义）
function rowExtentOf(card) {
  const rs = card?.rowSpan ?? card?.rspan;
  if (Number.isFinite(Number(rs))) return Math.max(1, Math.floor(Number(rs)));
  return colExtent(card);
}

// 碰撞：两个矩形在行列上都重叠才算碰撞
export function collides(a, b) {
  const aw = colExtent(a);
  const bw = colExtent(b);
  const ah = rowExtentOf(a);
  const bh = rowExtentOf(b);
  return a.col < b.col + bw && b.col < a.col + aw
    && a.row < b.row + bh && b.row < a.row + ah;
}

// 重排：把碰撞的项往下推，推到不冲突为止。
// 处理顺序按 (row, col, 原始顺序) 稳定排序；同格时输入顺序靠后的「后放」被下推。
export function resolve(items, { maxRow = 100 } = {}) {
  const placed = [];
  const ordered = [...(items ?? [])]
    .map((it, i) => ({ it, i }))
    .sort((a, b) => (Number(a.it?.row) || 0) - (Number(b.it?.row) || 0)
      || (Number(a.it?.col) || 0) - (Number(b.it?.col) || 0)
      || a.i - b.i);
  for (const { it } of ordered) {
    const cur = { ...it };
    let guard = 0;
    while (placed.some((p) => collides(p, cur)) && guard++ < maxRow) cur.row++;
    placed.push(cur);
  }
  return placed;
}

// 越界：超出列数的要夹回最后一列
export function clamp(item, cols) {
  const span = Math.max(1, Math.min(item.span ?? 1, cols));
  const col = Math.max(0, Math.min(item.col, cols - span));
  return { ...item, col, span };
}

// ---------- 数值小工具 ----------

function intOr(value, fallback) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function positiveInt(value, fallback = 1) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function clamp01(x) {
  return Number.isFinite(Number(x)) ? Math.max(0, Math.min(1, Number(x))) : 0;
}

// ---------- 1) 相对位置存储 ----------

// 题目原式的字面实现：列号 = 绝对位置 / 列数 取整。
// 这里的「绝对位置」是 row-major 的一维槽位号（positionAt 的 index），
// floor(p / cols) 得到它所在的行带；作为旧数据迁移/对照的确定性换算。
export function columnFromAbsolute(absolutePosition, cols) {
  const p = Number(absolutePosition);
  const c = positiveInt(cols, 1);
  if (!Number.isFinite(p)) return 0;
  return Math.max(0, Math.floor(p / c));
}
export const relativeColumn = columnFromAbsolute;
export const relativeCol = columnFromAbsolute;
export const absoluteToColumn = columnFromAbsolute;

// 绝对列 -> 相对横坐标分数 rx = col / colsOld（与列数无关的存储值）
export function toRelativeX(col, colsOld) {
  const c = positiveInt(colsOld, 1);
  const k = Math.max(0, Math.min(intOr(col, 0), c - 1));
  return k / c;
}

// 跨列宽度 -> 相对宽度分数 rw = span / colsOld
export function toRelativeSpan(span, colsOld) {
  const c = positiveInt(colsOld, 1);
  return Math.max(1, Math.min(intOr(span, 1), c)) / c;
}

// 相对横坐标分数 -> 新列数网格下的绝对列（先定跨度再夹回合法范围）
export function fromRelativeX(rx, colsNew, span = 1) {
  const c = positiveInt(colsNew, 1);
  const w = Math.max(1, Math.min(intOr(span, 1), c));
  const col = Math.floor(clamp01(rx) * c + 1e-9);
  return Math.max(0, Math.min(col, c - w));
}

// 相对宽度分数 -> 新列数下的跨列数
export function fromRelativeSpan(rw, colsNew) {
  const c = positiveInt(colsNew, 1);
  const r = Number.isFinite(Number(rw)) ? clamp01(rw) : 1 / c;
  return Math.max(1, Math.min(c, Math.round(r * c + 1e-9)));
}

// 单张旧卡片迁移为相对存储：{ id, rx, rw, row, ...元数据 }，
// 不再保留绝对 col/span，避免「两套坐标含义」。
export function toRelativeCard(card, { fromCols } = {}) {
  if (!card || typeof card !== 'object') return card;
  if (Number.isFinite(card.rx) && Number.isFinite(card.rw)) return { ...card };
  const colsOld = positiveInt(fromCols ?? card.cols ?? card.__cols, 1);
  const span = Math.max(1, Math.min(intOr(card.span, 1), colsOld));
  const col = Math.max(0, Math.min(intOr(card.col, 0), colsOld - span));
  const out = { ...card, rx: col / colsOld, rw: span / colsOld };
  delete out.col;
  delete out.span;
  return out;
}

// 整板迁移。第二参可传 fromCols 数字或 { fromCols }。
export function toRelativeLayout(items, fromCols) {
  const opts = typeof fromCols === 'object' && fromCols !== null ? fromCols : { fromCols };
  return [...(items ?? [])].map((it) => toRelativeCard(it, opts));
}

// 把任意存储形态投影到当前 cols 的工作网格：
//   相对记录（rx/rw）按比例映射；旧绝对记录（col/span）走 clamp。
export function projectCard(card, cols) {
  const c = positiveInt(cols, 1);
  if (!card || typeof card !== 'object') return card;
  const row = intOr(card.row, 0);
  if (Number.isFinite(card.rx) || Number.isFinite(card.rw)) {
    const span = fromRelativeSpan(card.rw, c);
    const col = fromRelativeX(Number.isFinite(card.rx) ? card.rx : 0, c, span);
    return { ...card, col, span, row, relative: true };
  }
  return { ...clamp({ ...card, row }, c), relative: false };
}

export function projectLayout(items, cols) {
  return [...(items ?? [])].map((it, i) => ({ ...projectCard(it, cols), _index: it._index ?? i }));
}

// ---------- 碰撞查询 ----------

// 返回所有碰撞对（用卡片 id 或下标标识）
export function collisionPairs(items) {
  const list = [...(items ?? [])];
  const pairs = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (collides(list[i], list[j])) {
        pairs.push([list[i].id ?? i, list[j].id ?? j]);
      }
    }
  }
  return pairs;
}

export function hasCollision(items) {
  const list = [...(items ?? [])];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (collides(list[i], list[j])) return true;
    }
  }
  return false;
}

// 语义别名：碰撞重排
export const resolveCollisions = resolve;

// ---------- 2) 行数预算 / 一屏适配 ----------

// 纵向版 columns()：给定视口高度与行高/间距，算一屏放得下的行数
export function rowsForHeight(height, { cellHeight = 200, gap = 16 } = {}) {
  if (!(height > 0) || !(cellHeight > 0)) return 1;
  return Math.max(1, Math.floor((height + gap) / (cellHeight + gap)));
}
export const maxRowsForHeight = rowsForHeight;

// rows 行网格的内容总高（含行间距）
export function heightForRows(rows, { cellHeight = 200, gap = 16 } = {}) {
  const r = Math.max(0, intOr(rows, 0));
  if (r === 0) return 0;
  return r * cellHeight + (r - 1) * gap;
}

// 布局实际占用的行数（取每张卡 row + 纵向跨度的最大值）
export function usedRows(items) {
  let m = 0;
  for (const it of items ?? []) {
    m = Math.max(m, intOr(it?.row, 0) + rowExtentOf(it));
  }
  return m;
}
export const boardRows = usedRows;

export function boardHeight(items, opts = {}) {
  return heightForRows(usedRows(items), opts);
}

// 卡片内容是否可缩放：显式 scalable/shrinkable 优先；否则按内容类型判定。
// 图表类（chart/graph/plot/...）可缩；列表/表格/时间线不行；未知类型按不可缩处理。
const DEFAULT_SCALABLE_KINDS = ['chart', 'graph', 'plot', 'sparkline', 'trend', 'area', 'line', 'bar', 'pie', 'gauge'];
const DEFAULT_NON_SCALABLE_KINDS = ['list', 'table', 'feed', 'timeline', 'tree', 'rows'];

export function isScalable(card, {
  scalableKinds = DEFAULT_SCALABLE_KINDS,
  nonScalableKinds = DEFAULT_NON_SCALABLE_KINDS,
} = {}) {
  if (typeof card?.scalable === 'boolean') return card.scalable;
  if (typeof card?.shrinkable === 'boolean') return card.shrinkable;
  const kind = String(card?.kind ?? card?.type ?? card?.contentType ?? card?.content ?? '').toLowerCase();
  if (!kind) return false;
  if (nonScalableKinds.some((k) => kind.includes(k))) return false;
  return scalableKinds.some((k) => kind.includes(k));
}

// 使用频率：frequency 优先，兼容 usage/uses/views；缺失按 0
export function frequencyOf(card) {
  const f = card?.frequency ?? card?.usage ?? card?.uses ?? card?.views;
  const n = Number(f);
  return Number.isFinite(n) ? n : 0;
}

// 频率降序稳定排序；同频按存储下标升序（先存入的优先保留）
export function rankByFrequency(items) {
  return [...(items ?? [])]
    .map((c, i) => ({ c, i: c._index ?? i }))
    .sort((a, b) => frequencyOf(b.c) - frequencyOf(a.c) || a.i - b.i)
    .map((x) => x.c);
}

// 按使用频率保留至多 limit 张
export function retainByFrequency(items, limit) {
  const n = positiveInt(limit, (items ?? []).length);
  return rankByFrequency(items).slice(0, n);
}
export const keepByFrequency = retainByFrequency;

// 缩小卡片（网格层）：可缩放卡片的纵向跨度压缩一行，下限 minRowSpan
export function compactCard(card, { minRowSpan = 1 } = {}) {
  const current = rowExtentOf(card);
  const rowSpan = Math.max(positiveInt(minRowSpan, 1), current - 1);
  return { ...card, rowSpan, compacted: rowSpan < current };
}

// 缩小卡片（像素层）：记录缩放比，渲染器据此缩放图表内容。
// 不传 scale 时视为不缩放（原样返回，scale 缺省为 1）。
export function scaleCard(card, scale) {
  if (!card || typeof card !== 'object') return card;
  if (scale === undefined || scale === null || !Number.isFinite(Number(scale))) {
    return { ...card, scale: card.scale ?? 1, scaled: card.scaled ?? false };
  }
  const s = clamp01(Number(scale));
  const factor = s === 0 ? 1 : s; // 0 视为非法，回退到不缩
  return { ...card, scale: factor, scaled: factor < 1 };
}
export const shrinkCard = scaleCard;

// 像素高度预算适配：总高超过 viewportHeight 时，给出统一缩放比，
// 只把可缩放卡片（图表）标记为该缩放；不可缩放卡片（列表）保持原尺寸。
// 这是给渲染层的内容缩放建议；网格行数预算的权威适配走 planDashboard/fitToRows。
// required < minScale 时即使压到下限也放不下，fits=false（调用方应改用频率保留）。
export function fitHeight(cards, viewportHeight, opts = {}) {
  const geo = { cellHeight: opts.cellHeight ?? 200, gap: opts.gap ?? 16 };
  const list = [...(cards ?? [])];
  const natural = boardHeight(list, geo);
  if (!(viewportHeight > 0) || natural <= viewportHeight) {
    return { cards: list, scale: 1, required: 1, height: natural, fits: true };
  }
  const minScale = Math.max(0.1, Math.min(1, opts.minScale ?? 0.5));
  const required = viewportHeight / natural;
  const scale = Math.max(minScale, Math.min(1, required));
  const fits = required >= minScale - 1e-9;
  const next = list.map((c) => (isScalable(c, opts) ? scaleCard(c, scale) : { ...c }));
  return { cards: next, scale, required, height: Math.round(natural * scale), fits };
}

// 行数预算适配（纯决策版）：输入工作网格卡片（带 col/row/span），
// 先做一次碰撞下推得到无冲突基线；超行时按与 planDashboard 相同的策略
// （先压缩可缩放卡片，再按频率保留）迭代，返回保留/隐藏/压缩结果。
export function fitToRows(placedCards, { maxRows, ...opts } = {}) {
  const cap = Number.isFinite(Number(maxRows)) ? positiveInt(maxRows, 1) : Infinity;
  const resolveOpts = { maxRow: opts.resolveMaxRow ?? 100000 };
  let active = resolve(
    [...(placedCards ?? [])].map((c, i) => ({ ...c, _index: c._index ?? i })),
    resolveOpts,
  );
  const hiddenCards = [];
  const shrunk = [];
  const actions = [];
  let rowsUsed = usedRows(active);
  let guard = 0;
  while (rowsUsed > cap && guard++ < 100000) {
    const shrinkable = active
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => isScalable(c, opts) && rowExtentOf(c) > positiveInt(opts.minRowSpan, 1))
      .sort((a, b) => rowExtentOf(b.c) - rowExtentOf(a.c) || (a.c._index ?? a.i) - (b.c._index ?? b.i));
    if (shrinkable.length > 0 && opts.allowShrink !== false && opts.strategy !== 'retain') {
      const target = shrinkable[0].c;
      const before = rowExtentOf(target);
      const idx = active.indexOf(target);
      active[idx] = compactCard(target, opts);
      shrunk.push({ id: target.id ?? target._index, rowSpanFrom: before, rowSpanTo: rowExtentOf(active[idx]) });
      actions.push('shrink');
    } else {
      const victim = active
        .map((c, i) => ({ c, i }))
        .sort((a, b) => frequencyOf(a.c) - frequencyOf(b.c)
          || (b.c._index ?? b.i) - (a.c._index ?? a.i))[0].c;
      const idx = active.indexOf(victim);
      const [removed] = active.splice(idx, 1);
      hiddenCards.push({ ...removed });
      actions.push('retain');
    }
    active = resolve(active, resolveOpts);
    rowsUsed = usedRows(active);
  }
  active.sort((a, b) => (a._index ?? 0) - (b._index ?? 0));
  return {
    cards: active,
    hidden: hiddenCards,
    hiddenIds: hiddenCards.map((c) => c.id ?? c._index),
    shrunk,
    rowsUsed,
    maxRows: Number.isFinite(cap) ? cap : null,
    fits: rowsUsed <= cap,
    strategy: actions.length ? [...new Set(actions)].join('+') : 'none',
  };
}

// 位置参数友好的行数限制入口：limitRows(cards, maxRows) 或 limitRows(cards, { maxRows, ... })
export function limitRows(cards, maxRowsOrOpts = {}, maybeOpts = {}) {
  const opts = typeof maxRowsOrOpts === 'number'
    ? { maxRows: maxRowsOrOpts, ...maybeOpts }
    : (maxRowsOrOpts ?? {});
  return fitToRows(cards, opts);
}
export const capRows = limitRows;
export const trimToRows = limitRows;
export const fitLayout = limitRows;
export const enforceRowLimit = limitRows;

// ---------- 3) 多屏：按窗口所占面积最大的屏算列数 ----------

// 窗口与某块屏的重叠面积（像素²）；不重叠为 0
export function overlapArea(window, screen) {
  if (!window || !screen) return 0;
  const wx = Number(window.x) || 0;
  const wy = Number(window.y) || 0;
  const ww = Number(window.w) || 0;
  const wh = Number(window.h) || 0;
  const sx = Number(screen.x) || 0;
  const sy = Number(screen.y) || 0;
  const sw = Number(screen.w) || 0;
  const sh = Number(screen.h) || 0;
  const ox = Math.min(wx + ww, sx + sw) - Math.max(wx, sx);
  const oy = Math.min(wy + wh, sy + sh) - Math.max(wy, sy);
  return Math.max(0, ox) * Math.max(0, oy);
}

// 窗口跨多块屏时，选与窗口重叠面积最大的那块；
// 面积并列取最先出现的屏（确定性）；完全不重叠时退回窗口中心所在屏。
export function screenByArea(window, screens) {
  if (!Array.isArray(screens) || screens.length === 0 || !window) return null;
  let best = screens[0];
  let bestArea = -1;
  for (const s of screens) {
    const area = overlapArea(window, s);
    if (area > bestArea) {
      bestArea = area;
      best = s;
    }
  }
  if (bestArea > 0) return best;
  const cx = (Number(window.x) || 0) + (Number(window.w) || 0) / 2;
  const cy = (Number(window.y) || 0) + (Number(window.h) || 0) / 2;
  for (const s of screens) {
    const sx = Number(s.x) || 0;
    const sy = Number(s.y) || 0;
    if (cx >= sx && cx < sx + (Number(s.w) || 0)
      && cy >= sy && cy < sy + (Number(s.h) || 0)) return s;
  }
  return best;
}
export const largestOverlapScreen = screenByArea;
export const dominantScreen = screenByArea;
export const screenWithLargestArea = screenByArea;

// 多屏窗口的列数：取面积最大屏的宽度走 columns()
export function columnsForWindow(window, screens, opts = {}) {
  const screen = screenByArea(window, screens);
  const width = screen?.w ?? window?.w ?? opts.width ?? 0;
  return columns(width, opts);
}
export const columnsForMultiScreen = columnsForWindow;

// ---------- 4) 重排触发：尺寸变化 AND 跨屏变化 ----------

function screenKeyOf(screen) {
  if (!screen) return null;
  if (screen.id != null) return `id:${screen.id}`;
  return `rect:${screen.x ?? 0},${screen.y ?? 0},${screen.w ?? 0},${screen.h ?? 0}`;
}

// 把一个布局上下文归一化为 { cols, width, screen, screenKey }。
// 给了 window+screens 时，主导屏按面积最大规则选（而不是中心规则）。
export function layoutContext(input = {}, opts = {}) {
  let screen = input.screen ?? null;
  const { window: win = null, screens = null } = input;
  if (win && Array.isArray(screens) && screens.length) screen = screenByArea(win, screens);
  const width = input.width ?? screen?.w ?? win?.w ?? 0;
  const cols = Number.isFinite(Number(input.cols)) ? positiveInt(input.cols, 1) : columns(width, opts);
  const screenKey = input.screenKey ?? screenKeyOf(screen)
    ?? (input.screenId != null ? `id:${input.screenId}` : null);
  return { cols, width, screen, screenKey };
}

// 比较两个上下文，返回需要重排的原因列表；无变化返回 null。
// 关键：窗口宽高没变、只是拖到另一块屏导致主导屏变化时，'screen' 原因仍会触发。
export function relayoutReason(prev, next, opts = {}) {
  const a = layoutContext(prev ?? {}, opts);
  const b = layoutContext(next ?? {}, opts);
  const reasons = [];
  if (b.cols !== a.cols) reasons.push('columns');
  if (b.screenKey !== a.screenKey) reasons.push('screen');
  const pw = prev?.width ?? a.width;
  const nw = next?.width ?? b.width;
  if (Number(pw) !== Number(nw)) reasons.push('width');
  return reasons.length ? reasons : null;
}

export function shouldRelayout(prev, next, opts = {}) {
  return relayoutReason(prev, next, opts) !== null;
}
export const needsRelayout = shouldRelayout;
export const relayoutChanged = shouldRelayout;

// ---------- 5) 一条龙管线与确定性回放 ----------

// 完整看板布局：
//   定列数（显式 cols / width / 多屏面积最大屏宽）
//   → 相对或绝对存储投影到当前网格
//   → 碰撞检测 + 后放项下推
//   → 行数预算：先缩可缩放卡片，再按频率保留
// 返回最终可见卡片（按存储顺序）、隐藏卡片、压缩记录与诊断信息。
export function planDashboard(stored, options = {}) {
  const geo = {
    minWidth: options.minWidth ?? 240,
    gap: options.gap ?? 16,
    cellHeight: options.cellHeight ?? 200,
  };

  // 1) 列数
  let screen = null;
  let cols;
  if (Number.isFinite(Number(options.cols))) {
    cols = positiveInt(options.cols, 1);
  } else if (options.window && Array.isArray(options.screens) && options.screens.length) {
    screen = screenByArea(options.window, options.screens);
    cols = columns(screen?.w ?? options.width ?? options.window.w ?? 0, geo);
  } else {
    cols = columns(options.width ?? 0, geo);
  }

  // 行数上限：显式 maxRows 优先，否则由视口高度推算；都不给则不限制
  const cap = Number.isFinite(Number(options.maxRows))
    ? positiveInt(options.maxRows, 1)
    : (Number.isFinite(Number(options.height)) ? rowsForHeight(options.height, geo) : Infinity);

  // 2) 投影
  let active = projectLayout(stored ?? [], cols);

  const hiddenCards = [];
  const shrunkEvents = [];
  const actions = [];
  const resolveOpts = { maxRow: options.resolveMaxRow ?? 100000 };

  let placed = resolve(active, resolveOpts);
  let rowsUsed = usedRows(placed);

  // 3) 行数预算适配（每轮只做一个单调动作：压缩一行跨度或移除一张卡，再整体重排）
  let guard = 0;
  while (rowsUsed > cap && guard++ < 100000) {
    const shrinkable = active
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => isScalable(c, options) && rowExtentOf(c) > positiveInt(options.minRowSpan, 1))
      .sort((a, b) => rowExtentOf(b.c) - rowExtentOf(a.c)
        || (a.c._index ?? a.i) - (b.c._index ?? b.i));

    if (shrinkable.length > 0 && options.allowShrink !== false && options.strategy !== 'retain') {
      const target = shrinkable[0].c;
      const before = rowExtentOf(target);
      const idx = active.indexOf(target);
      active[idx] = compactCard(target, { minRowSpan: options.minRowSpan ?? 1 });
      shrunkEvents.push({
        id: target.id ?? target._index,
        kind: target.kind ?? target.type ?? null,
        rowSpanFrom: before,
        rowSpanTo: rowExtentOf(active[idx]),
      });
      actions.push('shrink');
    } else {
      // 频率最低者先隐藏；同频时存储序靠后的先隐藏
      const victim = active
        .map((c, i) => ({ c, i }))
        .sort((a, b) => frequencyOf(a.c) - frequencyOf(b.c)
          || (b.c._index ?? b.i) - (a.c._index ?? a.i))[0].c;
      const idx = active.indexOf(victim);
      const [removed] = active.splice(idx, 1);
      hiddenCards.push({ ...removed });
      actions.push('retain');
    }

    placed = resolve(active, resolveOpts);
    rowsUsed = usedRows(placed);
  }

  // 输出按原始存储顺序排列，便于调用方与持久化对账
  placed.sort((a, b) => (a._index ?? 0) - (b._index ?? 0));

  return {
    cols,
    screen,
    maxRows: Number.isFinite(cap) ? cap : null,
    rowsUsed,
    fits: rowsUsed <= cap,
    cards: placed,
    visible: placed,
    keptIds: placed.map((c) => c.id ?? c._index),
    hidden: hiddenCards,
    hiddenIds: hiddenCards.map((c) => c.id ?? c._index),
    shrunk: shrunkEvents,
    shrunkIds: shrunkEvents.map((e) => e.id),
    strategy: actions.length ? [...new Set(actions)].join('+') : 'none',
    geometry: geo,
  };
}

// 同一串缩放/拖拽上下文重放：纯函数、无随机无时钟，相同输入逐字段相同
export function replayDashboard(stored, contexts, options = {}) {
  return [...(contexts ?? [])].map((ctx) => planDashboard(stored, { ...options, ...ctx }));
}

// 布局快照：只保留可比对的布局字段（不含内部 _index 等）
export function dashboardSnapshot(result) {
  if (!result) return null;
  return {
    cols: result.cols,
    rowsUsed: result.rowsUsed,
    maxRows: result.maxRows,
    fits: result.fits,
    strategy: result.strategy,
    cards: (result.cards ?? []).map((c) => ({
      id: c.id ?? c._index,
      col: c.col,
      row: c.row,
      span: c.span,
      rowSpan: rowExtentOf(c),
      scale: c.scale ?? 1,
    })),
    hiddenIds: [...(result.hiddenIds ?? [])],
    shrunkIds: [...(result.shrunkIds ?? [])],
  };
}

// ---------- 常用别名（兼容不同调用命名） ----------
export const relayoutDashboard = planDashboard;
export const layoutDashboard = planDashboard;
export const dashboardLayout = planDashboard;
export const arrangeDashboard = planDashboard;
export const computeDashboard = planDashboard;
export const fitDashboard = planDashboard;
export const resolveLayout = planDashboard;
export const layout = planDashboard;
export const relayout = planDashboard;
export const reflow = planDashboard;
export const buildLayout = planDashboard;
export const computeLayout = planDashboard;
export const runLayout = planDashboard;

export const relativePosition = columnFromAbsolute;
export const detectCollisions = collisionPairs;
export const findCollisions = collisionPairs;
export const pushCollisions = resolve;

export const canScale = isScalable;
export const canShrink = isScalable;
export const isShrinkable = isScalable;
export const cardScalable = isScalable;

export const pickScreenByArea = screenByArea;
export const screenForWindowArea = screenByArea;
export const columnsForScreen = columnsForWindow;
export const relayoutNeeded = shouldRelayout;
export const detectRelayout = relayoutReason;
