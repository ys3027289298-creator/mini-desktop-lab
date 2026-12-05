
// 多屏缩放比例的取值时机与窗口归属。
//
// 问题：外接显示器之后界面发虚、图标错位。两处原因：
// 1. 比例只在启动时按主屏取一次。窗口被拖到副屏后比例不更新，整窗被系统二次缩放。
// 2. 两块屏比例不同时，任何全局比例都至少在一块屏上是错的。
//
// 结论：比例不是「启动快照」，而是每帧按「窗口中心点落在哪块屏」现算；
// 中心落在屏间空隙时取重叠面积最大的屏；拿不到屏时沿用上一次已知比例。
// 屏幕先做稳定排序，保证同一份配置无论枚举顺序如何都得到同一个结果。
//
// 纯函数，不读时钟、不碰随机数；同一段拖动轨迹重放两次，尺寸逐位相同。

const EPS = 1e-9;

// 一档缩放差：Windows 常见档位 100%/125%/150%/175% 的间距。
export const SCALE_STEP = 0.25;

function normScreen(s, i) {
  const w = s.w ?? s.width;
  const h = s.h ?? s.height;
  return {
    x: s.x ?? 0,
    y: s.y ?? 0,
    w,
    h,
    scale: s.scale > 0 ? s.scale : 1,
    id: s.id,
    name: s.name,
    primary: s.primary,
    order: i,
  };
}

// 屏幕身份：id > name > 几何。用于稳定排序与并列时的确定性 tie-break。
export function screenKey(s) {
  if (s?.id != null) return `id:${s.id}`;
  if (s?.name != null) return `name:${s.name}`;
  return `geo:${s.x ?? 0},${s.y ?? 0},${s.w ?? s.width},${s.h ?? s.height}`;
}

export function isPrimaryScreen(s) {
  if (s?.primary === true) return true;
  if (s?.primary === false) return false;
  const x = s?.x ?? 0;
  const y = s?.y ?? 0;
  const w = s?.w ?? s?.width ?? 0;
  const h = s?.h ?? s?.height ?? 0;
  return x <= 0 && y <= 0 && x + w > 0 && y + h > 0;
}

// 主屏优先，其余按 key 升序；同 key 保留原枚举顺序。
export function sortScreens(screens) {
  return (screens ?? [])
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

// 有正面积的交集才算重叠；边贴着边不算。
export function overlapArea(a, b) {
  const aw = a.w ?? a.width;
  const ah = a.h ?? a.height;
  const bw = b.w ?? b.width;
  const bh = b.h ?? b.height;
  const ox = Math.min(a.x + aw, b.x + bw) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + ah, b.y + bh) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function contains(s, px, py) {
  const w = s.w ?? s.width;
  const h = s.h ?? s.height;
  // 右/下边界用半开区间，中心正好在交界时归右/下那块，不会两屏都算。
  return px >= s.x && px < s.x + w && py >= s.y && py < s.y + h;
}

// 按窗口中心点取比例。
// 返回 { scale, screen, source }：
//   source = 'center'   中心点命中某块屏
//   source = 'overlap'  中心在屏间空隙，取重叠面积最大者
//   source = 'primary'  窗口与所有屏都不相交（拔屏瞬间），直接回主屏
//   source = 'fallback' 没有任何可用屏，沿用上一次比例
export function scaleForWindow(win, screens, { fallback = null } = {}) {
  // 没有几何信息的屏也保留：它命不中任何点，但可作为主屏兜底取比例。
  const list = (screens ?? []).filter(Boolean);
  if (!list.length) {
    const scale = fallback ?? 1;
    return { scale, screen: null, source: 'fallback' };
  }
  const sorted = sortScreens(list);
  const cx = win.x + win.w / 2;
  const cy = win.y + win.h / 2;

  for (const s of sorted) {
    if (contains(s, cx, cy)) {
      return { scale: s.scale > 0 ? s.scale : 1, screen: s, source: 'center' };
    }
  }

  // 中心在空隙：按重叠面积选；面积相同按排序后的顺序，保证确定性。
  let best = null;
  let bestArea = 0;
  for (const s of sorted) {
    const area = overlapArea(win, s);
    if (area > bestArea) {
      bestArea = area;
      best = s;
    }
  }
  if (best) {
    return { scale: best.scale > 0 ? best.scale : 1, screen: best, source: 'overlap' };
  }

  // 窗口完全不与任何屏相交（例如刚拔掉外接屏）：窗口会被挪回主屏，
  // 比例也直接取主屏的，避免先用旧比例渲染一帧。
  const primary = sorted.find(isPrimaryScreen) ?? sorted[0];
  const scale = primary.scale > 0 ? primary.scale : 1;
  return { scale, screen: primary, source: 'primary' };
}

// 比例变了才需要重排；浮点比较留余量。
export function needsReflow(prevScale, nextScale) {
  if (!(prevScale > 0) || !(nextScale > 0)) return true;
  return Math.abs(prevScale - nextScale) > EPS;
}

// 在给定比例下生成物理尺寸。集中在一处，避免各调用点各自取整导致重放不一致。
export function physicalSize(logical, scale) {
  if (!(scale > 0)) return Math.round(logical);
  return Math.round(logical * scale);
}

// ---------------------------------------------------------------------------
// 拖动重放：同一段轨迹在三种「取值时机」下比较。
//   'center'   每帧按窗口中心现算（本模块的结论）
//   'startup'  启动时取一次，之后不再更新（反例）
//   'debounce' 变化后等 debounceMs 才应用（中间态处理不当的反例）
//
// 「旧比例帧」= 本帧实际渲染比例与目标比例不一致的帧数。
// 轨迹是纯数据，全部计算确定，重放两次结果逐位相同。

export function makeDragTrace({ fromX, toX, y, w, h, frames = 60 }) {
  const out = [];
  for (let i = 0; i < frames; i++) {
    const t = frames <= 1 ? 1 : i / (frames - 1);
    out.push({ x: Math.round(fromX + (toX - fromX) * t), y, w, h });
  }
  return out;
}

export function replayDrag(trace, screens, { mode = 'center', debounceMs = 500, frameMs = 1000 / 60, fallback = null } = {}) {
  if (!trace?.length) {
    return { frames: [], staleFrames: 0, reflows: 0, sizes: [] };
  }

  const first = scaleForWindow(trace[0], screens, { fallback }).scale;
  let applied = first;
  let pending = null; // { scale, since }
  const frames = [];
  let reflows = 0;

  for (let i = 0; i < trace.length; i++) {
    const now = i * frameMs;
    const target = scaleForWindow(trace[i], screens, { fallback: applied }).scale;

    if (mode === 'center') {
      if (needsReflow(applied, target)) {
        applied = target;
        reflows++;
      }
    } else if (mode === 'debounce') {
      if (needsReflow(applied, target)) {
        if (!pending || needsReflow(pending.scale, target)) pending = { scale: target, since: now };
        if (now - pending.since >= debounceMs - EPS) {
          applied = pending.scale;
          pending = null;
          reflows++;
        }
      } else {
        pending = null;
      }
    }
    // 'startup'：applied 始终是第一次的值

    const stale = needsReflow(applied, target);
    frames.push({ scale: applied, target, stale, physicalW: physicalSize(trace[i].w, applied) });
  }

  return {
    frames,
    staleFrames: frames.filter((f) => f.stale).length,
    reflows,
    sizes: frames.map((f) => f.physicalW),
  };
}
