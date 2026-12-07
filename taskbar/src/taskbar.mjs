
// 任务栏：图标合并、分组、缩略图、跳转列表、预览排序、窗口级标记、合并取舍
export function group(windows, keyOf) {
  const m = new Map();
  for (const w of windows) {
    const k = keyOf(w);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(w);
  }
  return [...m.entries()].map(([key, list]) => ({ key, count: list.length, windows: list }));
}

// 合并：同一应用的多窗口是否合并由设置决定，合并不影响真实窗口数
export function layout(groups, { combine = true } = {}) {
  return combine ? groups.map((g) => ({ ...g, display: 1 })) : groups.flatMap((g) => g.windows.map((w) => ({ window: w, display: 1 })));
}

// 激活：窗口切换时更新激活时间戳，预览排序以它为依据，而不是打开顺序
export function activate(windows, id, now) {
  return windows.map((w) => (w.id === id ? { ...w, activatedAt: now } : w));
}

// 预览列表：最近获得焦点的排第一；没有时间戳或时间戳相同时保持原顺序
export function orderPreview(windows) {
  return windows
    .map((w, i) => ({ w, i }))
    .sort((a, b) => ((b.w.activatedAt ?? -1) - (a.w.activatedAt ?? -1)) || (a.i - b.i))
    .map(({ w }) => w);
}

// 缩略图：窗口最小化时也要有缩略图，缩略图的比例由窗口比例定出
export function thumb(win, box) {
  const scale = Math.min(box.width / win.width, box.height / win.height);
  return { width: Math.round(win.width * scale), height: Math.round(win.height * scale) };
}

// 重抓间隔：由窗口内容的变化频率定出，变化越快间隔越短；上下限防抖也防拖慢任务栏
export function recaptureInterval(changesPerMinute, { minMs = 500, maxMs = 10000 } = {}) {
  if (!(changesPerMinute > 0)) return maxMs;
  const period = 60000 / changesPerMinute;
  return Math.round(Math.min(maxMs, Math.max(minMs, period)));
}

// 失焦重抓：缩略图不能停在第一次显示的样子，失焦且过了间隔就重抓；第一次显示必须抓
export function shouldRecapture({ focused, lastCapturedAt, now, changesPerMinute }) {
  if (focused) return false;
  if (lastCapturedAt === null || lastCapturedAt === undefined) return true;
  return now - lastCapturedAt >= recaptureInterval(changesPerMinute);
}

// 预览项：按激活顺序列出，未读标记画在具体窗口的缩略图上
export function previewList(windows, box) {
  return orderPreview(windows).map((w) => ({
    id: w.id,
    title: w.title,
    thumb: thumb(w, box),
    badge: Math.max(0, Math.trunc(Number(w.badge) || 0)),
  }));
}

// 跳转列表：最近打开的文件，数量由设置定出，太多会撑满菜单
export function jumpList(files, { max = 10 } = {}) {
  return files.slice(0, max);
}

// 推送权限：未读标记由另一个进程推来，需要单独授权，不能借用窗口管理的权限
export function createPushConsent({ granted = [], denied = [] } = {}) {
  const yes = new Set(granted);
  const no = new Set(denied);
  const waiting = new Set();
  return {
    // 首次请求要等用户确认，已拒绝的不再弹
    request(source) {
      if (yes.has(source)) return { ok: true, status: 'granted' };
      if (no.has(source)) return { ok: false, status: 'denied' };
      waiting.add(source);
      return { ok: false, status: 'pending' };
    },
    grant(source) { waiting.delete(source); no.delete(source); yes.add(source); return true; },
    deny(source) { waiting.delete(source); yes.delete(source); no.add(source); return true; },
    can(source) { return yes.has(source); },
    pending() { return [...waiting]; },
  };
}

// 标记下沉：推送必须点名窗口，挂到具体窗口而不是整个组；无权限、无窗口或未知窗口都拒绝
export function applyBadge(windows, push, consent) {
  if (!consent?.can?.(push?.source)) return { ok: false, reason: 'no_permission', windows };
  if (!push?.windowId) return { ok: false, reason: 'window_required', windows };
  if (!windows.some((w) => w.id === push.windowId)) return { ok: false, reason: 'unknown_window', windows };
  // 没给数量按一条未读算，显式 0 才表示清除
  const n = Math.trunc(Number(push.count ?? 1));
  const count = Number.isFinite(n) && n > 0 ? n : 0;
  const next = windows.map((w) => (w.id === push.windowId ? { ...w, badge: count } : w));
  return { ok: true, windows: next, windowId: push.windowId, count, cleared: count === 0 };
}

// 清除：看过哪个窗口就清哪个，不能把同组其他窗口的标记一起清掉
export function clearBadge(windows, windowId) {
  return windows.map((w) => (w.id === windowId ? { ...w, badge: 0 } : w));
}

// 组合计：组图标还能显示总数，但明细落在窗口级，点开预览才知道该找哪一个
export function groupBadge(windows) {
  const perWindow = new Map();
  let count = 0;
  for (const w of windows) {
    const n = Math.max(0, Math.trunc(Number(w.badge) || 0));
    if (n > 0) { perWindow.set(w.id, n); count += n; }
  }
  return { count, perWindow };
}

// 图标占宽：n 个图标加 n-1 个间隙
function footprint(n, iconWidth, gap) {
  return n <= 0 ? 0 : n * iconWidth + (n - 1) * gap;
}

// 合并取舍：两条路各算屏幕占用与查找耗时；放不下任务栏的直接淘汰，
// 都放得下时找得快的优先，耗时相差不到一档就选省地方的合并
export function compareStrategies(groups, {
  iconWidth = 40,
  gap = 4,
  barWidth = 1920,
  scanPerIconMs = 50,
  expandClickMs = 300,
  lookupTieMs = 100,
} = {}) {
  const windows = groups.reduce((n, g) => n + (g.count ?? g.windows?.length ?? 0), 0);
  const combineOccupied = footprint(groups.length, iconWidth, gap);
  const neverOccupied = footprint(windows, iconWidth, gap);
  // 目标落在多窗口组时才点开预览：多一次点击，再加扫一项预览（预览已按激活排序，目标通常在第一项）；
  // 全是单窗口组时合并图标直接打开，和不合并一样省事
  const hasMulti = groups.some((g) => (g.count ?? g.windows?.length ?? 0) > 1);
  const expandCost = hasMulti ? expandClickMs + scanPerIconMs : 0;
  // 合并：扫组图标，必要时点开预览
  const combineLookup = windows === 0 ? 0 : groups.length * scanPerIconMs + expandCost;
  // 不合并：所有窗口铺开，最坏要扫完才找到
  const neverLookup = windows * scanPerIconMs;
  const combine = { strategy: 'combine', icons: groups.length, occupiedPx: combineOccupied, lookupMs: combineLookup, fits: combineOccupied <= barWidth };
  const never = { strategy: 'never', icons: windows, occupiedPx: neverOccupied, lookupMs: neverLookup, fits: neverOccupied <= barWidth };

  let recommended;
  let reason;
  if (windows === 0) {
    recommended = 'combine';
    reason = 'empty';
  } else if (combine.fits !== never.fits) {
    recommended = combine.fits ? 'combine' : 'never';
    reason = 'fit';
  } else if (!combine.fits) {
    // 都放不下：只能选占宽小的，任务栏会溢出
    recommended = combineOccupied <= neverOccupied ? 'combine' : 'never';
    reason = 'overflow';
  } else if (Math.abs(combineLookup - neverLookup) <= lookupTieMs) {
    recommended = combineOccupied <= neverOccupied ? 'combine' : 'never';
    reason = 'tie_space';
  } else {
    recommended = combineLookup < neverLookup ? 'combine' : 'never';
    reason = 'lookup';
  }

  return { windowCount: windows, combine, never, recommended, reason };
}

// 按指标选出的布局：不再写死合并，由 compareStrategies 的结论定
export function chooseLayout(groups, options = {}) {
  const cmp = compareStrategies(groups, options);
  return { ...cmp, layout: layout(groups, { combine: cmp.recommended === 'combine' }) };
}
