
// 窗口管理：位置恢复、多窗口去重、边界夹取
//
// 恢复位置的三条硬约束：
// 1. 夹取式子（目标屏局部坐标）：w' = min(w, Sw)，
//    x' = ox + clamp(x - ox, 0, Sw - w')，y 同理。
// 2. 保存矩形与当前屏幕集合无正面积交集 → 回主屏夹进可见区。
// 3. 同样的布局恢复两次结果必须一致：屏幕先按稳定 key 排序，
//    选择目标屏只依赖几何集合，不依赖枚举顺序。

// 屏幕的稳定身份：显式 id/name 优先，否则用几何签名
export function screenKey(s) {
  if (s?.id != null) return `id:${s.id}`
  if (s?.name != null) return `name:${s.name}`
  return `geo:${s.x ?? 0},${s.y ?? 0},${s.w},${s.h}`
}

// 主屏判定：显式 primary 标记优先；否则按桌面约定「主屏原点在 (0,0)」
export function isPrimaryScreen(s) {
  if (s?.primary === true) return true
  if (s?.primary === false) return false
  const x = s?.x ?? 0
  const y = s?.y ?? 0
  return x <= 0 && y <= 0 && x + s.w > 0 && y + s.h > 0
}

// 与枚举顺序无关的屏幕排序：主屏优先，再按稳定身份/几何。
// 输入数组不会被修改。
export function sortScreens(screens) {
  return [...(screens ?? [])]
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      const pa = isPrimaryScreen(a.s) ? 0 : 1
      const pb = isPrimaryScreen(b.s) ? 0 : 1
      if (pa !== pb) return pa - pb
      const ka = screenKey(a.s)
      const kb = screenKey(b.s)
      if (ka < kb) return -1
      if (ka > kb) return 1
      // 同身份且同几何（现实中不会出现）时才回退原始下标，
      // 此时两块屏几何等价，夹取结果也等价。
      return a.i - b.i
    })
    .map(({ s }) => s)
}

export function primaryScreen(screens) {
  const list = sortScreens(screens)
  return list.find(isPrimaryScreen) ?? list[0] ?? null
}

// 两个矩形的正面积交集面积（仅边相切不算交集）
export function overlapArea(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return ox > 0 && oy > 0 ? ox * oy : 0
}

export function rectsIntersect(a, b) {
  return overlapArea(a, b) > 0
}

// 夹取到指定屏幕的可见区。
// 先把窗宽/高夹到不超过屏宽/屏高，再在目标屏的局部坐标系里
// 把保存值夹到 [0, 屏宽-窗宽] / [0, 屏高-窗高]，最后换回全局坐标。
// 目标屏原点为 (0,0) 时与题述式子逐字一致。
export function clampToScreen(bounds, screen) {
  const ox = screen.x ?? 0
  const oy = screen.y ?? 0
  const w = Math.min(bounds.w, screen.w)
  const h = Math.min(bounds.h, screen.h)
  const lx = bounds.x - ox
  const ly = bounds.y - oy
  const x = ox + Math.min(Math.max(lx, 0), Math.max(0, screen.w - w))
  const y = oy + Math.min(Math.max(ly, 0), Math.max(0, screen.h - h))
  return { x, y, w, h }
}

// 选择恢复目标屏（确定性）：
// - 与保存矩形有正面积交集的屏，按稳定排序取第一块
//   （排序保证主屏排在最前，所以跨两屏的宽条会落到主屏）；
// - 一块都不交集（窗口在已拔掉的外接屏上）→ 回主屏。
// 返回 { target, reason, hits }，hits 为所有交集屏及交集面积。
export function resolveRestoreTarget(saved, screens) {
  const list = sortScreens(screens)
  if (!list.length) return null
  const primary = list.find(isPrimaryScreen) ?? list[0]
  const hits = list
    .map((s) => ({ screen: s, area: overlapArea(saved, s) }))
    .filter((h) => h.area > 0)
  if (hits.length === 0) {
    return { target: primary, reason: 'no-intersection-primary', hits: [] }
  }
  // 稳定排序下的第一块交集屏：主屏参与交集时必然是它，
  // 对应「跨两屏宽条夹到主屏再缩宽」的反例规则。
  return { target: hits[0].screen, reason: hits.length > 1 ? 'multi-intersection-primary-first' : 'single-intersection', hits }
}

// 重启后恢复窗口位置，但要防屏幕数量变了导致窗口跑到屏幕外。
// 结果只依赖 screens 的几何集合，打乱传入顺序结果不变。
export function restoreBounds(saved, screens) {
  if (!saved || !screens?.length) return null
  const resolved = resolveRestoreTarget(saved, screens)
  if (!resolved) return null
  return clampToScreen(saved, resolved.target)
}

// 策略一：绝对坐标。保存的 x/y 直接当作新桌面全局坐标使用。
export function mapAbsolute(bounds) {
  return { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
}

// 策略二：距主屏中心的相对位置。
// 把窗口中心表示为「相对保存时主屏中心、按主屏宽高归一化」的偏移，
// 恢复时映射到当前主屏中心。主屏几何不变时该映射是恒等映射
// （同样布局恢复两次逐像素一致）；主屏换分辨率/尺寸时按比例跟随。
export function mapRelativeCenter(bounds, savePrimary, restorePrimary) {
  if (!savePrimary || !restorePrimary) return mapAbsolute(bounds)
  const scx = savePrimary.x + savePrimary.w / 2
  const scy = savePrimary.y + savePrimary.h / 2
  const cx = bounds.x + bounds.w / 2
  const cy = bounds.y + bounds.h / 2
  const rx = (cx - scx) / savePrimary.w
  const ry = (cy - scy) / savePrimary.h
  const ncx = restorePrimary.x + restorePrimary.w / 2 + rx * restorePrimary.w
  const ncy = restorePrimary.y + restorePrimary.h / 2 + ry * restorePrimary.h
  // 窗口坐标按整数像素落盘/恢复（与平台 DIP 取整惯例一致），
  // 也保证同一输入两次映射逐位相同。
  return {
    x: Math.round(ncx - bounds.w / 2),
    y: Math.round(ncy - bounds.h / 2),
    w: bounds.w,
    h: bounds.h,
  }
}

// 采集下次启动要持久化的布局记录：
// 策略选仿真中落地比例更高的「距主屏中心归一化相对位置」
// （bench/restore-sim.mjs：100k 场景 87.1% vs 绝对 85.1%，
//   主屏换分辨率一族 81.6% vs 71.6%；种子间稳定）。
// 记录保存时主屏几何，恢复时即使主屏换了尺寸也能按比例映射。
export function captureLayoutState(bounds, screens) {
  return {
    version: 1,
    strategy: 'relative-center',
    bounds: { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h },
    savePrimary: primaryScreen(screens) ? { ...primaryScreen(screens) } : null,
    savedAt: new Date().toISOString(),
  }
}

// 按选定策略映射后，再走统一的确定性夹取兜底。
// state: captureLayoutState() 的产物，或 { bounds, savePrimary?, strategy? }
// 未带 savePrimary 时相对映射退化为恒等（与绝对坐标同结果），
// 因此旧的只有 bounds 的存档也能安全恢复。
export function restoreLayout(state, screens) {
  const { bounds, savePrimary, strategy = 'relative-center' } = state ?? {}
  if (!bounds || !screens?.length) return null
  const primary = primaryScreen(screens)
  const mapped = strategy === 'relative-center'
    ? mapRelativeCenter(bounds, savePrimary ?? primary, primary)
    : mapAbsolute(bounds)
  return restoreBounds(mapped, screens)
}

// 多窗口：同 key 只允许一个，第二次调用聚焦已存在的
export function createWindowManager() {
  const wins = new Map()
  return {
    open(key, factory) {
      if (wins.has(key)) return { created: false, win: wins.get(key) }
      const w = factory()
      wins.set(key, w)
      return { created: true, win: w }
    },
    close(key) { return wins.delete(key) },
    has(key) { return wins.has(key) },
    count() { return wins.size },
  }
}
