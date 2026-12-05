
// 网格布局：列数计算、碰撞检测、重排、最小尺寸
export function columns(width, { minWidth = 240, gap = 16 } = {}) {
  if (minWidth <= 0) return 1;
  const n = Math.floor((width + gap) / (minWidth + gap));
  return Math.max(1, n);
}

// 行高：按行索引换算位置，索引从 0 开始
export function positionAt(index, cols, { cellHeight = 200, gap = 16 } = {}) {
  const col = index % cols;
  const row = Math.floor(index / cols);
  return { x: col * (cellHeight + gap), y: row * (cellHeight + gap), col, row };
}

// 碰撞：两个矩形在行列上都重叠才算碰撞
export function collides(a, b) {
  return a.col < b.col + b.span && b.col < a.col + a.span
    && a.row < b.row + b.span && b.row < a.row + a.span;
}

// 重排：把碰撞的项往下推，推到不冲突为止
export function resolve(items, { maxRow = 100 } = {}) {
  const placed = [];
  for (const it of [...items].sort((a, b) => a.row - b.row || a.col - b.col)) {
    let cur = { ...it };
    let guard = 0;
    while (placed.some((p) => collides(p, cur)) && guard++ < maxRow) cur.row++;
    placed.push(cur);
  }
  return placed;
}

// 越界：超出列数的要夹回最后一列
export function clamp(item, cols) {
  const span = Math.max(1, Math.min(item.span ?? 1, cols));
  const col = Math.max(0, Math.min(item.col, cols - span));
  return { ...item, col, span };
}
