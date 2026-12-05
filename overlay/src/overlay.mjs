
// 悬浮窗：置顶、点击穿透、多屏跟随、隐藏策略
export function topmost(state, { onTop = true } = {}) {
  if (state.minimized) return { level: 'hidden', reason: 'minimized' };
  return { level: onTop ? 'floating' : 'normal' };
}

// 穿透：透明区域不该拦截点击，否则用户点不到底下的应用
export function hitTest(point, regions, { transparent = true } = {}) {
  if (!transparent) return { hit: true, passthrough: false };
  const inAny = regions.some((r) => point.x >= r.x && point.x <= r.x + r.width
    && point.y >= r.y && point.y <= r.y + r.height);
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
