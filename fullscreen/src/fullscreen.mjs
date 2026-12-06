
// 全屏：进入方式、退出键、独占模式、状态同步
export function mode(request) {
  if (request.exclusive) return { mode: 'exclusive', cursorHidden: true };
  if (request.windowed) return { mode: 'borderless', cursorHidden: false };
  return { mode: 'normal' };
}

// 退出：Esc 不一定能退出，有些模式下要拦截系统键
export function canExit(mode, key, { allowEsc = true } = {}) {
  if (mode === 'normal') return { can: false, reason: 'not_fullscreen' };
  if (key === 'Escape') return allowEsc ? { can: true } : { can: false, reason: 'esc_disabled' };
  return { can: false, reason: 'wrong_key' };
}

// 状态同步：全屏可能由系统触发（比如用户按了系统快捷键），状态要以系统为准
export function reconcile(appIsFull, systemIsFull) {
  if (appIsFull === systemIsFull) return { changed: false, isFull: appIsFull };
  return { changed: true, isFull: systemIsFull, from: appIsFull };
}

// 尺寸：全屏之后可用区域会变，布局要按新尺寸重算而不是按旧比例拉伸
export function viewport(full, screen) {
  if (full) return { width: screen.width, height: screen.height, inset: 0 };
  return { width: screen.width - 40, height: screen.height - 80, inset: 20 };
}

// 独占全屏要设置一个由平台窗口管理器定出名字的窗口属性，两个主流桌面平台的名字不同。
// 这里只声明「独占」这个意图并按平台取对应的属性令牌；真实符号由平台层提供
// （macOS 走 NSWindowCollectionBehavior 的全屏位，Windows 走 DXGI 的独占全屏状态，
// 都不是单纯把窗口拉到屏幕大小）。窗口化全屏没有这个属性，挡不住系统通知。
const EXCLUSIVE_ATTRIBUTE = {
  win32: { attribute: 'exclusive-fullscreen', suppressNotifications: true },
  darwin: { attribute: 'exclusive-fullscreen', suppressNotifications: true },
};
export function platformAttribute(platform) {
  return EXCLUSIVE_ATTRIBUTE[platform] ?? { attribute: null, suppressNotifications: false };
}

// 独占之后通知被抑制。被抑制的条数 = 演示时长 / 通知平均间隔，向下取整（最后一条还没到就结束了）。
export function suppressedNotifications(durationMs, intervalMs) {
  if (!(intervalMs > 0)) return 0;
  return Math.floor(durationMs / intervalMs);
}

// 多显示器：全屏尺寸按窗口当前所在的屏算，依据是窗口中心点坐标，而不是默认主屏。
// 中心点不落在任何屏上（拖到了空隙）时回退主屏，避免拿到 undefined。
export function currentScreen(window, screens, primary) {
  if (!screens?.length) return primary ?? null;
  const cx = window.x + window.w / 2;
  const cy = window.y + window.h / 2;
  for (const s of screens) {
    if (cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h) return s;
  }
  return primary ?? screens[0];
}

// 按所在屏给出全屏区域，取代「一律按主屏尺寸」的旧算法，否则跨屏后会有一半在屏幕外。
export function fullscreenBounds(window, screens, primary) {
  const s = currentScreen(window, screens, primary);
  if (!s) return null;
  return { x: s.x, y: s.y, width: s.w, height: s.h, screen: s.id ?? null };
}

// 退出要拦截：拦截后先保存再退出。保存的进度取用户最后一次操作的时间，而不是退出当下。
// 没有任何操作时无可保存，直接退出。
export function planExit({ lastUserActionAt, now }) {
  if (lastUserActionAt == null) return { intercepted: true, save: false, exit: true };
  return { intercepted: true, save: true, progressAt: lastUserActionAt, staleMs: now - lastUserActionAt, exit: true };
}

// 分辨率变化（中途接投影仪等）：监听事件后对当前屏重新布局。
// 只有尺寸确实变了才重排，避免同样的事件重复触发导致闪动。
export function relayout(prevScreen, nextScreen) {
  if (!prevScreen || !nextScreen) return { relayout: false, reason: 'no_screen' };
  const changed = prevScreen.width !== nextScreen.width || prevScreen.height !== nextScreen.height;
  if (!changed) return { relayout: false, reason: 'unchanged' };
  return {
    relayout: true,
    reason: 'resolution_changed',
    viewport: { width: nextScreen.width, height: nextScreen.height, inset: 0 },
  };
}

// 取舍：独占全屏干净（通知被抑制）但切换慢；窗口化全屏切换快但会被通知盖住。
// 延迟未知时给一个保守默认，让调用方仍能拿到可比较的权衡结果。
const TRADEOFF = {
  exclusive: { notifications: 'suppressed', switchMs: 300 },
  borderless: { notifications: 'floating', switchMs: 50 },
};
export function chooseFullscreenKind(priority, { exclusiveSwitchMs, borderlessSwitchMs } = {}) {
  const table = {
    exclusive: { ...TRADEOFF.exclusive, ...(exclusiveSwitchMs != null && { switchMs: exclusiveSwitchMs }) },
    borderless: { ...TRADEOFF.borderless, ...(borderlessSwitchMs != null && { switchMs: borderlessSwitchMs }) },
  };
  if (priority === 'fast_switch') return { kind: 'borderless', ...table.borderless };
  if (priority === 'clean') return { kind: 'exclusive', ...table.exclusive };
  return { kind: 'borderless', ...table.borderless, reason: 'unknown_priority' };
}

// 反例：只在启动时读一次屏幕尺寸，中途换屏/接投影仪后缓存尺寸就和实际对不上。
// 记录读取时机，过期的缓存不能再用来算全屏。
export function screenSnapshot(screen, { at, now, ttlMs = 0 } = {}) {
  const stale = ttlMs > 0 && now - at > ttlMs;
  return { screen, at, valid: !stale, stale };
}
