
// 悬浮窗：置顶、点击穿透、多屏跟随、隐藏策略、位置记忆、拖动合并

// ---------------------------------------------------------------------------
// 层级：置顶方便用户随时查看，但不是绝对层级。支付确认、密码输入、电子签名
// 这类关键界面必须能把悬浮层压下去，否则交易信息会被盖住。
// 例外名单放在数据库里，这里用可注入的表接口；真实环境把表换成数据库适配器，
// 只要仍提供 has/list/count 即可。
// ---------------------------------------------------------------------------

export const TRANSACTION_SCREENS = Object.freeze([
  Object.freeze({ kind: 'payment_confirm', label: '支付确认' }),
  Object.freeze({ kind: 'password_input', label: '密码输入' }),
  Object.freeze({ kind: 'electronic_signature', label: '电子签名' }),
]);

function normalizeKind(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  return s || null;
}

function toRow(entry) {
  if (typeof entry === 'string') {
    const kind = normalizeKind(entry);
    if (!kind) return null;
    const known = TRANSACTION_SCREENS.find((s) => s.kind === kind);
    return { kind, label: known?.label ?? kind };
  }
  if (entry && typeof entry === 'object') {
    const kind = normalizeKind(entry.kind);
    if (!kind) return null;
    return { kind, label: entry.label ?? kind };
  }
  return null;
}

// 例外名册：默认内置三类交易界面，也可以注入任意行或换成真实数据库表。
export function createExceptionTable(seed = TRANSACTION_SCREENS) {
  const rows = new Map();

  function add(entry) {
    const row = toRow(entry);
    if (!row) return false;
    rows.set(row.kind, row);
    return true;
  }

  // 支持按 kind 或中文标签查询，避免调用方记错代码里的键名
  function keyOf(query) {
    const q = normalizeKind(query);
    if (!q) return null;
    if (rows.has(q)) return q;
    for (const [key, row] of rows) {
      if (normalizeKind(row.label) === q) return key;
    }
    return null;
  }

  for (const entry of seed ?? []) add(entry);

  return {
    add,
    remove(query) {
      const key = keyOf(query);
      return key ? rows.delete(key) : false;
    },
    has(query) {
      return keyOf(query) !== null;
    },
    get(query) {
      const key = keyOf(query);
      return key ? { ...rows.get(key) } : null;
    },
    list() {
      return [...rows.values()].map((r) => ({ ...r }));
    },
    count() {
      return rows.size;
    },
  };
}

export const defaultExceptionTable = createExceptionTable();

function isException(table, kind) {
  if (!table || !kind) return false;
  if (typeof table.has === 'function') return table.has(kind);
  if (Array.isArray(table)) {
    return table.some((entry) => {
      if (typeof entry === 'string') return normalizeKind(entry) === normalizeKind(kind);
      if (!entry || typeof entry !== 'object') return false;
      return normalizeKind(entry.kind) === normalizeKind(kind)
        || normalizeKind(entry.label) === normalizeKind(kind);
    });
  }
  return false;
}

// 例外名单里已有的界面数。内置名单应该正好等于交易类界面的数量。
export function exceptionCount(table = defaultExceptionTable) {
  return typeof table?.count === 'function' ? table.count() : 0;
}

// 内置的关键界面缺了哪一类，用来校验数据库初始化是否漏项
export function missingExceptionScreens(table = defaultExceptionTable) {
  return TRANSACTION_SCREENS
    .filter((s) => !isException(table, s.kind))
    .map((s) => s.kind);
}

export function topmost(state = {}, { onTop = true, exceptions = defaultExceptionTable, screenKind } = {}) {
  if (state.minimized) return { level: 'hidden', reason: 'minimized' };
  const kind = screenKind
    ?? state.screenKind
    ?? (typeof state.screen === 'string' ? state.screen : state.screen?.kind)
    ?? null;
  // 关键界面在前台时，悬浮层降到它下面，避免盖住收款账号、密码框、签名区
  if (kind && isException(exceptions, kind)) {
    return { level: 'beneath', reason: 'protected_screen', suppressedBy: kind, occludes: false };
  }
  const floating = onTop;
  return { level: floating ? 'floating' : 'normal', occludes: floating };
}

// ---------------------------------------------------------------------------
// 位置记忆：按屏幕比例保存，而不是绝对坐标。换分辨率后位置仍对得上。
// 两块屏宽高比差别很大时，比例会失真，这时不自动摆放，交回用户手动重摆。
// ---------------------------------------------------------------------------

function screenSize(screen) {
  return { width: screen?.width ?? screen?.w, height: screen?.height ?? screen?.h };
}

function validBox(box) {
  const size = screenSize(box);
  return box != null
    && Number.isFinite(box.x) && Number.isFinite(box.y)
    && Number.isFinite(size.width) && Number.isFinite(size.height)
    && size.width > 0 && size.height > 0;
}

const clamp01 = (n) => Math.min(1, Math.max(0, n));

export function savePosition(win, screen) {
  if (!validBox(win) || !validBox(screen)) return null;
  const { width: sw, height: sh } = screenSize(screen);
  const { width: ww, height: wh } = screenSize(win);
  const spanX = sw - ww;
  const spanY = sh - wh;
  // 窗口比屏幕还大时没有可移动范围，比例无从谈起
  if (spanX <= 0 || spanY <= 0) return null;
  return {
    rx: clamp01((win.x - screen.x) / spanX),
    ry: clamp01((win.y - screen.y) / spanY),
    aspect: sw / sh,
    width: ww,
    height: wh,
  };
}

export function restorePosition(saved, screen, size = null, { maxAspectDrift = 0.15 } = {}) {
  const manual = (reason, extra = {}) => ({ ok: false, reason, needsManualPlacement: true, ...extra });
  if (!saved
    || !Number.isFinite(saved.rx) || !Number.isFinite(saved.ry)
    || !Number.isFinite(saved.aspect) || saved.aspect <= 0) {
    return manual('invalid_saved');
  }
  const { width: sw, height: sh } = screenSize(screen);
  if (!Number.isFinite(screen?.x) || !Number.isFinite(screen?.y) || !(sw > 0) || !(sh > 0)) {
    return manual('invalid_screen');
  }
  const { width: ww, height: wh } = size ?? { width: saved.width, height: saved.height };
  if (!(ww > 0) || !(wh > 0)) return manual('invalid_size');

  const spanX = sw - ww;
  const spanY = sh - wh;
  if (spanX <= 0 || spanY <= 0) return manual('window_too_large');

  const aspect = sw / sh;
  const drift = Math.abs(aspect - saved.aspect) / Math.max(aspect, saved.aspect);
  // 宽高比差太多时，比例在两个方向上被拉伸得不一致，恢复出来的位置会失真
  if (drift > maxAspectDrift) {
    return manual('aspect_mismatch', { drift, savedAspect: saved.aspect, aspect });
  }

  return {
    ok: true,
    needsManualPlacement: false,
    x: Math.round(screen.x + clamp01(saved.rx) * spanX),
    y: Math.round(screen.y + clamp01(saved.ry) * spanY),
    rx: clamp01(saved.rx),
    ry: clamp01(saved.ry),
  };
}

// ---------------------------------------------------------------------------
// 点击穿透：半透明窗口的空白也要让点击落到下面的应用。
// 内容边界要排除阴影，以及圆角之外那部分空白；圆角内接的点才算命中。
// ---------------------------------------------------------------------------

function shadowMargins(shadow) {
  if (typeof shadow === 'number') {
    const m = Math.max(0, shadow);
    return { left: m, right: m, top: m, bottom: m };
  }
  const s = shadow ?? {};
  return {
    left: Math.max(0, s.left ?? 0),
    right: Math.max(0, s.right ?? 0),
    top: Math.max(0, s.top ?? 0),
    bottom: Math.max(0, s.bottom ?? 0),
  };
}

export function contentBounds(rect, { shadow = 0, radius = 0 } = {}) {
  const m = shadowMargins(shadow);
  const width = Math.max(0, rect.width - m.left - m.right);
  const height = Math.max(0, rect.height - m.top - m.bottom);
  const r = Math.min(Math.max(0, radius), Math.min(width, height) / 2);
  return {
    x: rect.x + m.left,
    y: rect.y + m.top,
    width,
    height,
    radius: r,
  };
}

function inRoundedRect(point, r) {
  if (!(r.width > 0) || !(r.height > 0)) return false;
  if (point.x < r.x || point.x > r.x + r.width || point.y < r.y || point.y > r.y + r.height) {
    return false;
  }
  const radius = Math.min(Math.max(0, r.radius ?? 0), Math.min(r.width, r.height) / 2);
  if (radius === 0) return true;
  // 落在四角的圆角方形里时，再判断是否在内接圆内
  const cx = point.x < r.x + radius
    ? r.x + radius
    : (point.x > r.x + r.width - radius ? r.x + r.width - radius : point.x);
  const cy = point.y < r.y + radius
    ? r.y + radius
    : (point.y > r.y + r.height - radius ? r.y + r.height - radius : point.y);
  if (cx === point.x || cy === point.y) return true;
  const dx = point.x - cx;
  const dy = point.y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

// 穿透：透明区域不该拦截点击，否则用户点不到底下的应用。
// regions 应是 contentBounds() 算出的内容区，而不是整个透明窗口。
export function hitTest(point, regions, { transparent = true } = {}) {
  if (!transparent) return { hit: true, passthrough: false };
  const inAny = regions.some((r) => inRoundedRect(point, r));
  return { hit: inAny, passthrough: !inAny };
}

// 多屏：窗口被拖到另一块屏时坐标要换算，否则会跑到看不见的地方
export function followScreen(win, screens) {
  const cx = win.x + win.width / 2;
  const cy = win.y + win.height / 2;
  const hit = screens.find((s) => cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height);
  if (!hit) return { ok: false, reason: 'off_screen' };
  return { ok: true, screen: hit, relative: { x: cx - hit.x, y: cy - hit.y } };
}

// 隐藏：全屏应用运行时悬浮窗要藏起来，否则会挡住别人的内容
export function shouldHide(ctx) {
  if (ctx.otherAppFullscreen) return { hide: true, reason: 'other_fullscreen' };
  if (ctx.userHidden) return { hide: true, reason: 'user' };
  return { hide: false };
}

// ---------------------------------------------------------------------------
// 拖动：鼠标移动事件频率高于渲染帧率。按帧分桶，每帧只保留最后一个位置，
// 每帧最多重绘一次。合并后拖动流畅，代价是层级高则方便但可能遮挡——所以
// 遮挡问题由上面的关键界面例外名单兜底。
// ---------------------------------------------------------------------------

export function coalesceMoves(events, { frameMs = 1000 / 60 } = {}) {
  if (!(frameMs > 0) || !Array.isArray(events)) return [];
  const valid = events.filter((e) => e
    && Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.t));
  if (!valid.length) return [];

  const t0 = Math.min(...valid.map((e) => e.t));
  const frames = new Map();
  for (const e of valid) {
    const frame = Math.floor((e.t - t0) / frameMs);
    const cur = frames.get(frame);
    if (!cur) {
      frames.set(frame, { ...e, frame, merged: 1 });
      continue;
    }
    cur.merged += 1;
    // 同一帧内可能有乱序事件，保留时间戳最新的那个位置
    if (e.t >= cur.t) {
      Object.assign(cur, e, { frame, merged: cur.merged });
    }
  }

  return [...frames.values()].sort((a, b) => a.frame - b.frame);
}
