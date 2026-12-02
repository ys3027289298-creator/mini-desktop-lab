
// 桌面主题：跟随系统、深浅切换、强调色、标题栏
export function resolveMode(setting, systemMode) {
  if (setting === 'system') return systemMode === 'dark' ? 'dark' : 'light';
  return setting === 'dark' ? 'dark' : 'light';
}

// 切换不改变窗口状态：主题变了不该让窗口重新挂载
export function applyTheme(current, next) {
  if (current === next) return { changed: false };
  return { changed: true, mode: next, needsRepaint: true };
}

// 强调色：用户可能选了不符合对比度的颜色，要回退到安全的
export function safeAccent(color, background, ratioFn, { min = 3 } = {}) {
  if (ratioFn(color, background) >= min) return color;
  return background === '#ffffff' ? '#0a5' : '#8cf';
}

// 标题栏：深色系统配深色标题栏，配错了会有一条白边
export function titleBarColor(mode, palette = { dark: '#1e1e1e', light: '#fafafa' }) {
  return mode === 'dark' ? palette.dark : palette.light;
}

// 主题持久化：没设置过就跟随系统，别写死
export function loadSetting(stored) {
  if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  return 'system';
}
