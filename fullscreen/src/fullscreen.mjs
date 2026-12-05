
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
