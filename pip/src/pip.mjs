
// 画中画：窗口位置约束、层级、进入退出条件、尺寸限制
export function place(win, area, { margin = 16 } = {}) {
  const maxX = area.width - win.width - margin;
  const maxY = area.height - win.height - margin;
  return {
    x: Math.max(margin, Math.min(maxX, win.x)),
    y: Math.max(margin, Math.min(maxY, win.y)),
  };
}

// 层级：画中画要浮在内容之上，但不能挡住主菜单栏
export function layer(win, reserved = []) {
  const blocked = reserved.some((r) => win.x < r.x + r.width && r.x < win.x + win.width
    && win.y < r.y + r.height && r.y < win.y + win.height);
  return { blocked, action: blocked ? 'move' : 'show' };
}

// 条件：只有视频类内容能进画中画，且要有可播放的源
export function canEnter(ctx) {
  if (!ctx.hasVideo) return { ok: false, reason: 'no_video' };
  if (!ctx.playing) return { ok: false, reason: 'not_playing' };
  if (ctx.drm) return { ok: false, reason: 'drm_protected' };
  return { ok: true };
}

// 尺寸：太小看不清，太大失去画中画的意义
export function clampSize(win, { minW = 240, minH = 135, maxRatio = 0.4, area } = {}) {
  const maxW = area ? area.width * maxRatio : 800;
  const w = Math.max(minW, Math.min(maxW, win.width));
  const h = Math.max(minH, Math.round(w * (win.height / win.width || 0.5625)));
  return { width: Math.round(w), height: h };
}
