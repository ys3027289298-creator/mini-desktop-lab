// 右键菜单定位：统一坐标系、边缘翻转、多屏比例、字体缩放叠加
//
// 约定：
// - cursor / screens / window 都用「屏幕物理像素」表示
// - menu.width / menu.height 是布局里的「逻辑像素」，不含界面缩放与字体缩放
// - 界面缩放取窗口中心所在屏的 scale，字体缩放任全局设置
// - 总比例 = 界面缩放 × 字体缩放，菜单的物理尺寸由这个乘积定出
export function validScale(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function totalScale(interfaceScale, fontScale = 1) {
  const a = validScale(interfaceScale) ? interfaceScale : 1;
  const b = validScale(fontScale) ? fontScale : 1;
  return a * b;
}

// 位置公式：屏幕位置 = 逻辑位置 × 缩放比
export function toScreenPosition(logical, scale) {
  const s = validScale(scale) ? scale : 1;
  return {
    x: Math.round(logical.x * s),
    y: Math.round(logical.y * s),
  };
}

export function toLogicalPosition(screenPos, scale) {
  const s = validScale(scale) ? scale : 1;
  return {
    x: screenPos.x / s,
    y: screenPos.y / s,
  };
}

// 菜单的物理尺寸：按「叠加之后的总比例」乘，取整后至少 1 像素
export function scaledMenuSize(menu, scale, { min = 1 } = {}) {
  const s = validScale(scale) ? scale : 1;
  const w = Number(menu?.width) || 0;
  const h = Number(menu?.height) || 0;
  return {
    width: Math.max(min, Math.round(w * s)),
    height: Math.max(min, Math.round(h * s)),
  };
}

function dims(rect) {
  return {
    x: Number(rect?.x) || 0,
    y: Number(rect?.y) || 0,
    w: Number(rect?.w ?? rect?.width) || 0,
    h: Number(rect?.h ?? rect?.height) || 0,
  };
}

function scaleOf(screen) {
  const v = screen?.scale ?? screen?.scaleFactor;
  return validScale(v) ? v : 1;
}

function containsPoint(screen, x, y) {
  const b = dims(screen);
  // 半开区间：点恰在交界时只归一块屏，和 screens 模块一致
  return x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
}

function centerOf(rect) {
  const b = dims(rect);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

// 菜单属于窗口，归属屏按「窗口中心落在哪块屏」判断；
// 中心落在屏间空隙时用光标所在屏兜底，再退到第一块屏。
export function screenForWindow(windowRect, screens, { fallbackPoint = null } = {}) {
  if (!screens?.length) return null;
  if (windowRect) {
    const c = centerOf(windowRect);
    const hit = screens.find((s) => containsPoint(s, c.x, c.y));
    if (hit) return hit;
  }
  if (fallbackPoint) {
    const hit = screens.find((s) => containsPoint(s, fallbackPoint.x, fallbackPoint.y));
    if (hit) return hit;
  }
  return screens[0] ?? null;
}

// 定位：先按总比例把菜单位置和尺寸都换算成物理像素，再判断剩余空间、决定翻转。
// 每次打开都现算，不缓存比例——菜单生命周期很短，重算比监听缩放变化更简单。
export function placeContextMenu({
  cursor,
  menu,
  screens,
  window: windowRect,
  fontScale = 1,
  padding = 0,
} = {}) {
  if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) {
    return { ok: false, reason: 'bad_cursor' };
  }
  if (!menu || !validScale(Number(menu.width)) || !validScale(Number(menu.height))) {
    return { ok: false, reason: 'bad_menu' };
  }
  if (!screens?.length) return { ok: false, reason: 'no_screen' };

  const screen = screenForWindow(windowRect, screens, { fallbackPoint: cursor });
  if (!screen) return { ok: false, reason: 'no_screen' };

  const b = dims(screen);
  const interfaceScale = scaleOf(screen);
  const font = validScale(fontScale) ? fontScale : 1;
  const total = totalScale(interfaceScale, font);
  const size = scaledMenuSize(menu, total);

  const pad = Number.isFinite(padding) && padding >= 0 ? padding : 0;
  const left = b.x + pad;
  const top = b.y + pad;
  const right = b.x + b.w - pad;
  const bottom = b.y + b.h - pad;

  // 光标可能落在归属屏之外（比如窗口跨屏、但菜单从另一块屏上唤起），
  // 先夹进可用区域，否则后面的剩余空间会是负数。
  const cx = Math.min(Math.max(cursor.x, left), right);
  const cy = Math.min(Math.max(cursor.y, top), bottom);

  const space = {
    right: right - cx,
    left: cx - left,
    below: bottom - cy,
    above: cy - top,
  };

  let x;
  let horizontal;
  let flippedX = false;
  let clampedX = false;
  if (space.right >= size.width) {
    x = cx;
    horizontal = 'right';
  } else if (space.left >= size.width) {
    // 右边放不下就往左展开：菜单右边缘贴着光标
    x = cx - size.width;
    horizontal = 'left';
    flippedX = true;
  } else {
    // 两边都不够（菜单比屏还宽）：夹进屏内，能露多少露多少
    x = Math.max(left, Math.min(cx, right - size.width));
    horizontal = 'clamped';
    clampedX = true;
  }

  let y;
  let vertical;
  let flippedY = false;
  let clampedY = false;
  if (space.below >= size.height) {
    y = cy;
    vertical = 'down';
  } else if (space.above >= size.height) {
    y = cy - size.height;
    vertical = 'up';
    flippedY = true;
  } else {
    y = Math.max(top, Math.min(cy, bottom - size.height));
    vertical = 'clamped';
    clampedY = true;
  }

  const fits = x >= left && x + size.width <= right && y >= top && y + size.height <= bottom;

  return {
    ok: true,
    screen,
    anchor: { x: cx, y: cy },
    scales: { interface: interfaceScale, font, total },
    size,
    position: { x, y },
    direction: { horizontal, vertical },
    flipped: { horizontal: flippedX, vertical: flippedY },
    clamped: { horizontal: clampedX, vertical: clampedY },
    fits,
    space,
    // 给只接受逻辑坐标的框架用：物理位置反算回逻辑位置
    logicalPosition: toLogicalPosition({ x, y }, total),
  };
}
