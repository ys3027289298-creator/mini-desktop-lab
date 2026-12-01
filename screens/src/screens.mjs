
// 多屏与 DPI：坐标换算、跨屏窗口归属、缩放比例、缩放监听、跨屏策略、像素取整
//
// 三条结论（推导与实测见 ../DESIGN.md）：
// 1. 缩放监听：订阅显示配置事件 + 500ms 合并重排；缩放和位置一次算好，
//    窗口被移回主屏时先换比例再挪位置。
// 2. 跨屏策略：不锁边界。两屏缩放差不到一档（0.25）按主屏渲染，
//    到一档及以上按窗口中心所在屏渲染。
// 3. 尺寸取整：三种规则按「相邻元素交界处最大错位」排序，累计误差补偿最小，
//    每次布局从零累计，保证同一屏幕配置重放结果一致。

// 一档缩放差：Windows 常见档位 100%/125%/150%/175%...
export const SCALE_STEP = 0.25;
// 窗口中心在两屏交界抖动时，半秒内可能连续重排两次；合并成一次。
export const SCALE_DEBOUNCE_MS = 500;
const EPS = 1e-9;

// ---------------------------------------------------------------------------
// 基础换算

export function toDIP(physical, scaleFactor) {
  if (!(scaleFactor > 0)) return -1;
  return physical / scaleFactor;
}
export function toPhysical(dip, scaleFactor) {
  if (!(scaleFactor > 0)) return -1;
  return Math.round(dip * scaleFactor);
}

// 窗口中心落在哪个屏，就归哪个屏
export function screenOf(window, screens) {
  if (!screens?.length) return null;
  const cx = window.x + window.w / 2;
  const cy = window.y + window.h / 2;
  for (const s of screens) {
    if (cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h) return s;
  }
  return null;
}

// 跨屏拖动的最大可用区域
export function unionRect(screens) {
  if (!screens?.length) return null;
  const x = Math.min(...screens.map((s) => s.x));
  const y = Math.min(...screens.map((s) => s.y));
  const r = Math.max(...screens.map((s) => s.x + s.w));
  const b = Math.max(...screens.map((s) => s.y + s.h));
  return { x, y, w: r - x, h: b - y };
}

// 不同缩放的屏之间拖窗口，尺寸要保持视觉一致
export function transferScale(window, fromScale, toScale) {
  if (!(fromScale > 0) || !(toScale > 0)) return null;
  const k = toScale / fromScale;
  return { ...window, w: Math.round(window.w * k), h: Math.round(window.h * k) };
}

// ---------------------------------------------------------------------------
// 屏幕的稳定身份与排序
//
// 同一套屏幕配置无论枚举顺序如何，必须选出同一块主屏、得到同一套布局。
// 主屏判定：显式 primary 优先；否则按桌面约定「原点所在的屏」。

export function screenKey(s) {
  if (s?.id != null) return `id:${s.id}`;
  if (s?.name != null) return `name:${s.name}`;
  return `geo:${s.x ?? 0},${s.y ?? 0},${s.w},${s.h}`;
}

export function isPrimaryScreen(s) {
  if (s?.primary === true) return true;
  if (s?.primary === false) return false;
  const x = s?.x ?? 0;
  const y = s?.y ?? 0;
  return x <= 0 && y <= 0 && x + s.w > 0 && y + s.h > 0;
}

export function sortScreens(screens) {
  return [...(screens ?? [])]
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      const pa = isPrimaryScreen(a.s) ? 0 : 1;
      const pb = isPrimaryScreen(b.s) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ka = screenKey(a.s);
      const kb = screenKey(b.s);
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return a.i - b.i;
    })
    .map(({ s }) => s);
}

export function primaryScreen(screens) {
  const list = sortScreens(screens);
  return list.find(isPrimaryScreen) ?? list[0] ?? null;
}

// 有正面积的交集才算重叠，边相切不算
export function overlapArea(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function screenWithMaxOverlap(window, screens) {
  let best = null;
  let bestArea = 0;
  for (const s of screens) {
    const area = overlapArea(window, s);
    if (area > bestArea) { bestArea = area; best = s; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 跨屏策略：按缩放差定边界
//
// |scaleA - scaleB| < 一档 → 按主屏渲染，副屏上的出入看不出来；
// 到一档及以上 → 必须按窗口中心所在屏切，否则副屏文字明显发虚。
// 不采用「拖到边界吸住」的限制：双屏办公时把窗口拖一半过去是常用操作。

export function scaleGapSteps(a, b) {
  if (!(a > 0) || !(b > 0)) return Infinity;
  return Math.abs(a - b) / SCALE_STEP;
}

// 参与判断的屏幕：与窗口有重叠的屏；窗口只落在一块屏时，把它和主屏一起看。
// 这样「窗口完全在 150% 副屏、主屏 100%」也会判成需要跟中心走。
export function involvedScreens(window, screens) {
  const list = sortScreens(screens);
  const primary = list.find(isPrimaryScreen) ?? list[0] ?? null;
  if (!window) return list;
  const hit = list.filter((s) => overlapArea(window, s) > 0);
  if (!hit.length) return primary ? [primary] : [];
  if (primary && !hit.includes(primary)) hit.push(primary);
  return hit;
}

// 返回 'primary' | 'window-center'
export function crossScreenPolicy(screens, window) {
  const list = sortScreens(screens);
  if (!list.length) return 'primary';
  const primary = list.find(isPrimaryScreen) ?? list[0];
  const involved = window ? involvedScreens(window, list) : list;
  const base = primary.scale ?? 1;
  const worst = Math.max(...involved.map((s) => scaleGapSteps(s.scale ?? 1, base)));
  return worst >= 1 - EPS ? 'window-center' : 'primary';
}

// 窗口渲染该用的缩放比例。
// - 无屏幕：null，由调用方保留上一次的值（渲染不能停摆）
// - 策略为 primary：主屏比例，副屏上允许一点不一致
// - 策略为 window-center：中心所在屏；中心在空隙时取重叠面积最大的屏
export function scaleForWindow(window, screens) {
  const list = sortScreens(screens);
  if (!list.length) return null;
  const primary = list.find(isPrimaryScreen) ?? list[0];
  if (crossScreenPolicy(list, window) === 'primary') return primary.scale ?? 1;
  const byCenter = screenOf(window, list);
  const byOverlap = screenWithMaxOverlap(window, list);
  const target = byCenter ?? byOverlap ?? primary;
  return target.scale ?? 1;
}

// 监听器拿到的值兜底：没有可用比例时退回上一次，避免用 0 或 undefined 重排。
export function renderScale(window, screens, previous = 1) {
  const s = scaleForWindow(window, screens);
  return s ?? (previous > 0 ? previous : 1);
}

// ---------------------------------------------------------------------------
// 缩放监听
//
// 订阅后缩放变化不再使用启动时的快照；事件先合并，再统一重排。
// 平台事件名不完全相同，存在哪个订阅哪个；回调异常不能打断系统事件分发。

const DISPLAY_EVENTS = ['display-metrics-changed', 'display-added', 'display-removed', 'scale-factor-changed'];

export function watchScale(emitter, onChange, { delayMs = SCALE_DEBOUNCE_MS, schedule = setTimeout, cancel = clearTimeout } = {}) {
  if (!emitter || typeof emitter.on !== 'function' || typeof onChange !== 'function') {
    return { stop() {}, flush() {}, get pending() { return false; } };
  }
  let timer = null;
  let pendingArgs = null;
  let stopped = false;

  const fire = () => {
    timer = null;
    if (stopped) return;
    const args = pendingArgs;
    pendingArgs = null;
    if (!args) return;
    try { onChange(...args); } catch { /* 监听器异常不透传 */ }
  };

  const handler = (...args) => {
    if (stopped) return;
    pendingArgs = args;
    if (timer !== null) cancel(timer);
    timer = schedule(fire, delayMs);
  };

  for (const e of DISPLAY_EVENTS) emitter.on(e, handler);

  const remove = () => {
    for (const e of DISPLAY_EVENTS) {
      if (typeof emitter.removeListener === 'function') emitter.removeListener(e, handler);
      else if (typeof emitter.off === 'function') emitter.off(e, handler);
    }
  };

  return {
    stop() {
      stopped = true;
      if (timer !== null) cancel(timer);
      timer = null;
      pendingArgs = null;
      remove();
    },
    // 立即派发尚未落地的变化（例如窗口移动前的最后一次切换）
    flush() {
      if (timer !== null) { cancel(timer); timer = null; }
      fire();
    },
    get pending() { return pendingArgs !== null; },
  };
}

// 显式防抖器：不依赖真实定时器，便于自检与重放。
export function createScaleDebouncer({ delayMs = SCALE_DEBOUNCE_MS, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let pending = null;
  let timer = null;
  return {
    push(scale, apply) {
      pending = { scale, apply };
      if (timer !== null) cancel(timer);
      timer = schedule(() => {
        timer = null;
        const p = pending;
        pending = null;
        if (p) p.apply(p.scale);
      }, delayMs);
    },
    flush() {
      if (timer !== null) { cancel(timer); timer = null; }
      if (pending) { const p = pending; pending = null; p.apply(p.scale); }
    },
    cancel() {
      if (timer !== null) { cancel(timer); timer = null; }
      pending = null;
    },
    get pending() { return pending ? pending.scale : null; },
  };
}

// ---------------------------------------------------------------------------
// 尺寸取整
//
// 物理像素 = 逻辑像素 × 缩放比例。乘积的小数部分就是缝隙的来源，
// 缝隙数 = 交界处物理坐标为小数的边数。
//
// 三种规则：
// - floor：每个元素尺寸都向下取整，整排偏小；
// - ceil：都向上，整排偏大；
// - accum：累计误差补偿（Bresenham），把上一次的余数带进下一次。
//
// 评价指标：相邻元素交界处的最大错位像素（相对理想物理坐标的偏差）。
// 累计误差不会在边界上重新归零，所以 floor/ceil 会随元素个数累积偏移。

export function seamCount(widths, scale) {
  if (!(scale > 0)) return -1;
  let n = 0;
  let cum = 0;
  for (const w of widths ?? []) {
    cum += w;
    const p = cum * scale;
    if (Math.abs(p - Math.round(p)) > EPS) n++;
  }
  return n;
}

// 单次布局的结果：物理尺寸、物理交界、理想交界、每个交界处的错位。
// 每次调用都从零累计，同样的输入必然得到同样的输出。
export function layoutRow(widths, scale, mode = 'accum') {
  if (!(scale > 0)) return null;
  if (mode !== 'floor' && mode !== 'ceil' && mode !== 'accum') return null;
  const list = widths ?? [];
  const physical = [];
  const edges = [0];
  const exactEdges = [0];
  const drift = [0];
  let cum = 0;
  let err = 0;
  for (const w of list) {
    const exact = w * scale;
    cum += w;
    exactEdges.push(cum * scale);
    let p;
    if (mode === 'floor') p = Math.floor(exact + EPS);
    else if (mode === 'ceil') p = Math.ceil(exact - EPS);
    else {
      p = Math.round(exact + err);
      err = exact + err - p;
    }
    physical.push(p);
    edges.push(edges[edges.length - 1] + p);
    drift.push(edges[edges.length - 1] - cum * scale);
  }
  const maxDrift = Math.max(...drift.map(Math.abs));
  const meanDrift = drift.reduce((a, b) => a + Math.abs(b), 0) / drift.length;
  return {
    scale,
    mode,
    physical,
    edges,
    exactEdges,
    drift,
    maxDrift,
    meanDrift,
    finalDrift: drift[drift.length - 1],
    seams: seamCount(list, scale),
  };
}

// 只取相邻交界处的最大错位像素；用于三种取整方式排序。
export function maxAdjacentDrift(widths, scale, mode = 'accum') {
  const r = layoutRow(widths, scale, mode);
  return r ? r.maxDrift : -1;
}

// 一次算出三种规则的对比表，便于设计评审与基准脚本复用。
export function compareRounding(widths, scale) {
  const modes = ['floor', 'ceil', 'accum'];
  return modes
    .map((mode) => {
      const r = layoutRow(widths, scale, mode);
      return { mode, maxDrift: r.maxDrift, meanDrift: r.meanDrift, finalDrift: r.finalDrift };
    })
    .sort((a, b) => a.maxDrift - b.maxDrift || Math.abs(a.finalDrift) - Math.abs(b.finalDrift));
}

// ---------------------------------------------------------------------------
// 整窗布局与屏幕拔插

function clampRect(bounds, screen) {
  const ox = screen.x ?? 0;
  const oy = screen.y ?? 0;
  const w = Math.min(bounds.w, screen.w);
  const h = Math.min(bounds.h, screen.h);
  const x = ox + Math.min(Math.max(bounds.x - ox, 0), Math.max(0, screen.w - w));
  const y = oy + Math.min(Math.max(bounds.y - oy, 0), Math.max(0, screen.h - h));
  return { x, y, w, h };
}

// 整套屏幕配置上的确定性布局：
// - 屏幕先稳定排序；
// - 每窗的比例与边界一次算完，不依赖屏幕传入顺序；
// - 窗口在已拔掉的屏上时，先落到主屏并将比例切到主屏。
export function layoutWindows(windows, screens, { mode = 'accum' } = {}) {
  const list = sortScreens(screens);
  if (!list.length) return [];
  const primary = list.find(isPrimaryScreen) ?? list[0];
  return (windows ?? []).map((win) => {
    const scale = scaleForWindow(win, list);
    const inside = screenOf(win, list);
    const target = inside ?? screenWithMaxOverlap(win, list) ?? primary;
    const bounds = inside
      ? { x: win.x, y: win.y, w: win.w, h: win.h }
      : clampRect(win, target);
    const row = win.widths ? layoutRow(win.widths, scale, mode) : null;
    return {
      id: win.id ?? null,
      scale,
      bounds,
      screenKey: screenKey(target),
      ...(row ? { row } : {}),
    };
  });
}

// 反例：外接屏拔掉后，原来在那块屏上的窗口要挪回主屏。
// 这里直接按新屏幕集合算目标比例和目标位置，调用方先切比例再挪窗，
// 不会出现「按旧比例渲染一帧再恢复」的糊屏。
export function rehomeWindows(windows, screensAfter, { mode = 'accum' } = {}) {
  return layoutWindows(windows, screensAfter, { mode });
}
