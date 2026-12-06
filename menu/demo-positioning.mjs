
// 右键菜单定位对照：同一批光标位置 × 不同缩放配置，逐项比较各方案的落点、尺寸与越界量。
// 输出是确定性的，同一份输入连跑两次输出逐字节相同。

import {
  placeContextMenu, toScreenPosition, totalScale, scaledMenuSize,
} from './src/context-menu.mjs';

const MENU = { width: 200, height: 160 };
const SCREENS = [
  { label: '100%', screen: { x: 0, y: 0, w: 1920, h: 1080, scale: 1 } },
  { label: '150%', screen: { x: 0, y: 0, w: 1920, h: 1080, scale: 1.5 } },
];
const FONTS = [1, 1.25];
const CURSORS = [
  { name: '空旷处', x: 400, y: 300 },
  { name: '靠右', x: 1820, y: 300 },
  { name: '靠下', x: 400, y: 1000 },
  { name: '右下角', x: 1900, y: 1060 },
  // 临界：未缩放的 200×160 放得下，缩放后的 300×240 放不下（150% 下）
  { name: '临界右', x: 1700, y: 300 },
  { name: '临界下', x: 400, y: 900 },
];

function overflowOf(pos, size, screen) {
  return {
    left: Math.max(0, screen.x - pos.x),
    top: Math.max(0, screen.y - pos.y),
    right: Math.max(0, pos.x + size.width - (screen.x + screen.w)),
    bottom: Math.max(0, pos.y + size.height - (screen.y + screen.h)),
  };
}

function sumOverflow(o) {
  return o.left + o.top + o.right + o.bottom;
}

// 旧方案 A：位置按物理像素换算，菜单尺寸仍按逻辑像素直接当物理用（坐标系不统一）。
// 光标 100 在 150% 下变成 150，菜单却仍是 200 宽——菜单左上角跑离光标。
function legacyMixed(cursor, screen) {
  const pos = toScreenPosition(cursor, screen.scale);
  const size = { width: MENU.width, height: MENU.height };
  return { pos, size, offset: { x: pos.x - cursor.x, y: pos.y - cursor.y }, overflow: overflowOf(pos, size, screen) };
}

// 旧方案 B：坐标系已统一，菜单尺寸也按比例放大，但翻转判据仍拿「未缩放的逻辑尺寸」比剩余空间。
function legacyLogicalJudge(cursor, screen, fontScale) {
  const total = totalScale(screen.scale, fontScale);
  const size = scaledMenuSize(MENU, total);           // 实际物理尺寸
  const judge = { width: MENU.width, height: MENU.height }; // 判据用的旧尺寸
  const edge = { right: screen.x + screen.w, bottom: screen.y + screen.h };
  const x = cursor.x + judge.width <= edge.right ? cursor.x : Math.max(screen.x, cursor.x - size.width);
  const y = cursor.y + judge.height <= edge.bottom ? cursor.y : Math.max(screen.y, cursor.y - size.height);
  return { pos: { x, y }, size, overflow: overflowOf({ x, y }, size, screen) };
}

// 采用方案：坐标系统一到物理像素，尺寸按总比例，翻转判据用缩放后的尺寸。
function adopted(cursor, screen, fontScale) {
  const r = placeContextMenu({
    cursor, menu: MENU, screens: [screen],
    window: { x: 0, y: 0, w: 1200, h: 800 }, fontScale,
  });
  return {
    pos: r.position, size: r.size, direction: r.direction,
    overflow: overflowOf(r.position, r.size, screen),
  };
}

// 对照方案 C：全部换成逻辑像素来算，最后整体乘一次比例再交给系统。
// 落点与采用方案一致，代价是多一层反算，且逻辑屏边界在非整数比例下会落在半像素。
function allLogical(cursor, screen, fontScale) {
  const total = totalScale(screen.scale, fontScale);
  const c = { x: cursor.x / screen.scale, y: cursor.y / screen.scale };
  const sw = screen.w / screen.scale;
  const sh = screen.h / screen.scale;
  const w = MENU.width * fontScale;
  const h = MENU.height * fontScale;
  let x = c.x;
  let y = c.y;
  let hdir = 'right';
  let vdir = 'down';
  if (c.x + w > sw) { x = c.x - w; hdir = 'left'; }
  if (c.y + h > sh) { y = c.y - h; vdir = 'up'; }
  x = Math.max(0, x);
  y = Math.max(0, y);
  return {
    pos: toScreenPosition({ x, y }, screen.scale),
    size: scaledMenuSize(MENU, total),
    direction: { horizontal: hdir, vertical: vdir },
    overflow: overflowOf(toScreenPosition({ x, y }, screen.scale), scaledMenuSize(MENU, total), screen),
  };
}

const rows = [];
for (const { label, screen } of SCREENS) {
  for (const font of FONTS) {
    for (const cursor of CURSORS) {
      const a = legacyMixed(cursor, screen);
      const b = legacyLogicalJudge(cursor, screen, font);
      const c = adopted(cursor, screen, font);
      const d = allLogical(cursor, screen, font);
      const size = scaledMenuSize(MENU, totalScale(screen.scale, font));
      rows.push({
        screen: label, font, cursor: cursor.name, total: totalScale(screen.scale, font),
        size,
        legacyMixed: { pos: a.pos, offset: a.offset, overflow: sumOverflow(a.overflow) },
        legacyJudge: { pos: b.pos, overflow: sumOverflow(b.overflow) },
        adopted: { pos: c.pos, dir: c.direction, overflow: sumOverflow(c.overflow) },
        allLogical: { pos: d.pos, dir: d.direction, overflow: sumOverflow(d.overflow) },
        // 采用方案与「全部逻辑像素」逐项相同
        sameAsLogical: c.pos.x === d.pos.x && c.pos.y === d.pos.y
          && c.size.width === d.size.width && c.size.height === d.size.height
          && sumOverflow(c.overflow) === sumOverflow(d.overflow),
        // 尺寸与解析式 width × 界面 × 字体 的取整值一致
        sizeError: Math.abs(c.size.width - Math.round(MENU.width * totalScale(screen.scale, font))),
      });
    }
  }
}

const summary = {
  scenarioCount: rows.length,
  // 旧方案 A 的菜单左上角相对光标的平均偏移（物理像素）
  mixedMeanOffset: rows.reduce((a, r) => a + (r.legacyMixed.offset.x + r.legacyMixed.offset.y) / 2, 0) / rows.length,
  mixedTotalOverflow: rows.reduce((a, r) => a + r.legacyMixed.overflow, 0),
  judgeTotalOverflow: rows.reduce((a, r) => a + r.legacyJudge.overflow, 0),
  adoptedTotalOverflow: rows.reduce((a, r) => a + r.adopted.overflow, 0),
  allLogicalTotalOverflow: rows.reduce((a, r) => a + r.allLogical.overflow, 0),
  sameAsLogicalCount: rows.filter((r) => r.sameAsLogical).length,
  sizeErrorSum: rows.reduce((a, r) => a + r.sizeError, 0),
};

console.log(JSON.stringify({ rows, summary }, null, 2));
