// 打印：分页、页边距、缩放、打印预览的行数
//
// 三条结论（推导与实测见 ../DESIGN.md）：
// 1. 每页容量：可用行数 = 每页行数 - 表头行数 - 页脚行数；表头多行时一并扣。
// 2. 分页依据：行高不固定时按高度分页 —— 先按打印宽度做一次排版测量，
//    再累计每行高度，超过可用高度就换页。
// 3. 超宽处理：缩放到适应宽度，下限 = 最小可读字号 ÷ 基础字号；
//    缩到下限仍放不下，就按列分页。
//
// 同一份报表重排两次得到同样的分页结果：测量只依赖输入的行内容和宽度，
// 不读时钟、不读随机数，分页边界是行下标而不是对象身份。

const EPS = 1e-6;

// ---------------------------------------------------------------------------
// 结论一：每页容量

// 真正能放数据的行数。表头和页脚都按行数扣，所以表头两行时可用行数要少两行。
export function pageCapacity(rowsPerPage, { header = 1, footer = 0 } = {}) {
  const usable = rowsPerPage - header - footer;
  return usable > 0 ? usable : 0;
}

// 按行数分页：简单，但行高变化时会溢出。只在无法测量行高时使用。
export function paginate(totalRows, rowsPerPage, { header = 1, footer = 0 } = {}) {
  if (rowsPerPage <= 0) return [];
  const usable = Math.max(1, rowsPerPage - header - footer);
  const pages = [];
  for (let i = 0; i < totalRows; i += usable) {
    pages.push({ from: i, to: Math.min(totalRows, i + usable), rows: Math.min(usable, totalRows - i) });
  }
  return pages;
}

// 缩放：内容宽度超出可打印宽度时按比例缩，但不小于一个下限
export function fitScale(contentWidth, printableWidth, { min = 0.5 } = {}) {
  if (contentWidth <= 0 || printableWidth <= 0) return -1;
  return Math.max(min, Math.min(1, printableWidth / contentWidth));
}

// 页边距：毫米转点，1 毫米约 2.8346 点
export function mmToPt(mm) {
  return Math.round(mm * 2.8346 * 100) / 100;
}

// 预览：给出每页的起始行，避免整份渲染再截
export function previewRows(pages, rows, limit = 3) {
  return pages.slice(0, limit).map((p) => rows.slice(p.from, p.to));
}

// ---------------------------------------------------------------------------
// 结论三：缩放与超宽

// 基础字号 10.5 磅（中文正文五号），缩到 7 磅以下印刷品就难读，据此下限约 0.67。
export const BASE_FONT_PT = 10.5;
export const MIN_READABLE_PT = 7;

export function minReadableScale({ basePt = BASE_FONT_PT, minReadablePt = MIN_READABLE_PT } = {}) {
  if (!(basePt > 0) || !(minReadablePt > 0)) return -1;
  return Math.min(1, minReadablePt / basePt);
}

// 横向打印和缩放两选一：横向宽度更大时按横向排，仍超宽再算缩放下限。
// fits=false 表示缩到下限仍超宽，需要走分页打印列。
export function planPrintWidth(contentWidth, printableWidth, {
  min = minReadableScale(),
  landscapeWidth = null,
} = {}) {
  if (!(contentWidth > 0) || !(printableWidth > 0)) {
    return { scale: -1, fits: false, needColumnPages: false, effectiveWidth: 0, pageContentWidth: 0, minScale: min };
  }
  const effectiveWidth = landscapeWidth > 0 ? Math.max(printableWidth, landscapeWidth) : printableWidth;
  const raw = effectiveWidth / contentWidth;
  const scale = Math.max(min, Math.min(1, raw));
  // 需要缩到的比例 raw 不低于下限才算放得下；raw ≥ 1 时根本不缩
  const fits = raw >= min - EPS;
  return {
    scale,
    fits,
    needColumnPages: !fits,
    effectiveWidth,
    // 这一组参数下，一页横向能放下的原内容宽度（等于 effectiveWidth ÷ scale）
    pageContentWidth: effectiveWidth / scale,
    minScale: min,
  };
}

// 列分页：按列宽成组切，尽量不把一列拆到两页。
// 单列本身比一页还宽时，这一列单独成页并标记 split（只能拆），不丢内容。
export function paginateColumns(colWidths, printableWidth, { min = minReadableScale() } = {}) {
  const widths = (colWidths ?? []).map((w) => (w > 0 ? w : 0));
  const total = widths.reduce((a, b) => a + b, 0);
  if (!(total > 0) || !(printableWidth > 0)) return [];
  const raw = printableWidth / total;
  const scale = Math.max(min, Math.min(1, raw));
  // 只靠缩放就能放下：返回单带，用上面的 scale
  if (raw >= min - EPS) {
    return { scale, bands: [{ cols: widths.map((_, i) => i), split: false, contentWidth: total }] };
  }
  // 缩到下限后，一页在原坐标系里能覆盖的宽度
  const bandWidth = printableWidth / scale;
  const bands = [];
  let cols = [];
  let used = 0;
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i];
    if (cols.length && used + w > bandWidth + EPS) {
      bands.push({ cols, split: false, contentWidth: used });
      cols = [];
      used = 0;
    }
    cols.push(i);
    used += w;
    if (used > bandWidth + EPS) {
      // 这一列单独就超出一页
      bands.push({ cols, split: true, contentWidth: used });
      cols = [];
      used = 0;
    }
  }
  if (cols.length) bands.push({ cols, split: false, contentWidth: used });
  return { scale, bands };
}

// ---------------------------------------------------------------------------
// 结论二：按高度分页

// 同一行里不同字的宽度：CJK/全角按 1 个字号，其余按 0.5 个字号（比例字体近似）。
// 不依赖具体字体文件，重排结果只跟字符串内容有关。
export function charWidthEm(ch) {
  const c = ch.codePointAt(0);
  if (c > 0xffff) return 1;
  if (
    (c >= 0x2e80 && c <= 0x9fff) || // CJK 部首、假名、汉字
    (c >= 0xac00 && c <= 0xd7af) || // 谚文
    (c >= 0xf900 && c <= 0xfaff) || // CJK 兼容
    (c >= 0xfe30 && c <= 0xfe4f) || // CJK 兼容形式
    (c >= 0x3000 && c <= 0x303f) || // CJK 标点
    (c >= 0xff00 && c <= 0xff60) || // 全角 ASCII
    (c >= 0xffe0 && c <= 0xffe6)    // 全角符号
  ) return 1;
  return 0.5;
}

// 按列宽把文本折成视觉行；宽度不够放一个字时至少占一行，不丢字。
export function wrapText(text, colWidth, fontSizePt) {
  const str = String(text ?? '');
  if (!(colWidth > 0) || !(fontSizePt > 0) || !str) {
    return [{ text: str, heightPt: fontSizePt > 0 ? fontSizePt : 0 }];
  }
  const lines = [];
  let cur = '';
  let curW = 0;
  for (const ch of str) {
    if (ch === '\n') { lines.push(cur); cur = ''; curW = 0; continue; }
    const w = charWidthEm(ch) * fontSizePt;
    if (cur && curW + w > colWidth + EPS) { lines.push(cur); cur = ''; curW = 0; }
    cur += ch;
    curW += w;
  }
  lines.push(cur);
  return lines.map((t) => ({ text: t, heightPt: fontSizePt }));
}

// 单个单元格高度 = 折行行数 × 行距 + 上下内边距；显式 minHeightPt 会抬高（图片等）。
export function measureCell(cell, { colWidths = [], paddingPt = 0, lineHeight = 1.2 } = {}) {
  const span = Math.max(1, cell?.colSpan ?? 1);
  let width = 0;
  for (let i = 0; i < span && i < colWidths.length; i++) width += colWidths[i];
  const font = cell?.fontSizePt > 0 ? cell.fontSizePt : BASE_FONT_PT;
  const lineH = font * (cell?.lineHeight > 0 ? cell.lineHeight : lineHeight);
  const minH = cell?.minHeightPt > 0 ? cell.minHeightPt : 0;
  if (minH > 0 && cell?.text == null) {
    return { heightPt: Math.max(minH, lineH), lines: 1, width };
  }
  const lines = wrapText(cell?.text ?? '', Math.max(width - paddingPt * 2, EPS), font);
  return { heightPt: Math.max(minH, lines.length * lineH + paddingPt * 2), lines: lines.length, width };
}

// 一行记录的高度 = 各单元格折行高度的最大值。
// colWidths 是整表列宽；每个单元格从自己所在的列开始取宽度（跨列就往后累加）。
export function measureRow(row, { colWidths = [], paddingPt = 0, lineHeight = 1.2 } = {}) {
  const cells = row?.cells ?? [];
  let heightPt = 0;
  let col = 0;
  for (const c of cells) {
    const span = Math.max(1, c?.colSpan ?? 1);
    const m = measureCell(c, { colWidths: colWidths.slice(col, col + span), paddingPt, lineHeight });
    if (m.heightPt > heightPt) heightPt = m.heightPt;
    col += span;
  }
  return { heightPt, cells: cells.length };
}

// 只给数字（外部已测）就直接用。
export function rowHeight(row, layout = {}) {
  if (typeof row === 'number') return row > 0 ? row : 0;
  if (row?.heightPt > 0 && !row?.cells) return row.heightPt;
  return measureRow(row, layout).heightPt;
}

// 纯文本行（没有 cells 结构）：按字号量一行高度；文本里有换行就数换行。
// 这是 measureRows 对字符串数组的兜底，避免文本行被量成 0 高。
export function textRowHeight(text, { width = 0, fontSizePt = BASE_FONT_PT, lineHeight = 1.2, paddingPt = 0 } = {}) {
  const lineH = fontSizePt * lineHeight;
  if (!(width > 0)) return lineH + paddingPt * 2;
  const lines = wrapText(text, Math.max(width - paddingPt * 2, EPS), fontSizePt);
  return lines.length * lineH + paddingPt * 2;
}

// 行统一入口：数字 / 文本 / 行对象（单元格）。

// 没有显式列宽时按各列最长内容估算，再按 contentWidth 等比分配。
// 纯文本行没有列结构，整行按 contentWidth 当作一列。
export function inferColumnWidths(rows, contentWidth) {
  const list = rows ?? [];
  const hasCells = list.some((r) => (r?.cells ?? []).length > 0);
  if (!hasCells) return [contentWidth > 0 ? contentWidth : BASE_FONT_PT * 4];
  const n = Math.max(1, ...list.map((r) => (r?.cells ?? []).reduce((a, c) => a + (c?.colSpan ?? 1), 0)), 1);
  const em = Array.from({ length: n }, () => 0);
  for (const r of rows ?? []) {
    let col = 0;
    for (const c of r?.cells ?? []) {
      const span = c?.colSpan ?? 1;
      const font = c?.fontSizePt > 0 ? c.fontSizePt : BASE_FONT_PT;
      let w = 0;
      for (const line of String(c?.text ?? '').split('\n')) {
        w = Math.max(w, [...line].reduce((a, ch) => a + charWidthEm(ch) * font, 0));
      }
      if (col < n) em[col] = Math.max(em[col], w / span);
      col += span;
    }
  }
  const total = em.reduce((a, b) => a + b, 0);
  if (!(contentWidth > 0) || total <= 0) return em.map((e) => e || BASE_FONT_PT * 4);
  const k = contentWidth / total;
  return em.map((e) => (e > 0 ? e * k : contentWidth / n));
}

// 表头高度按实际行模型累加；表头两行就量两行，不再只扣一行。
export function measureHeader(headerRows, { colWidths = [], paddingPt = 0, lineHeight = 1.2 } = {}) {
  let h = 0;
  for (const r of headerRows ?? []) {
    h += measureRow(r, { colWidths, paddingPt, lineHeight }).heightPt;
  }
  return h;
}

// 正文排一次版：拿到每行高度与列宽。宽度按最终内容宽度定；
// 缩放是等比缩放，折行位置不变，所以这里不乘 scale。
export function measureRows(rows, { contentWidth = 0, colWidths = [], paddingPt = 0, lineHeight = 1.2 } = {}) {
  const widths = colWidths?.length ? colWidths : inferColumnWidths(rows, contentWidth);
  const heights = (rows ?? []).map((r, i) => ({
    index: i,
    heightPt: typeof r === 'string'
      ? textRowHeight(r, { width: widths.reduce((a, b) => a + b, 0), paddingPt, lineHeight })
      : rowHeight(r, { colWidths: widths, paddingPt, lineHeight }),
  }));
  return { colWidths: widths, rows: heights };
}

// 按高度分页：累计高度超过可用高度就换页。
// headerPt / footerPt 是表头、页脚高度；多行表头要先累加再传，不能只按一行扣。
// 一行比整页还高时单独占一页并标 overflow，不丢内容。
// minRows 是页脚前的孤行控制：尾页只有 1 行时，若并回上一页仍不超过可用高度就并回去。
export function paginateByHeight(heights, pageHeight, { headerPt = 0, footerPt = 0, minRows = 2 } = {}) {
  const list = Array.isArray(heights) ? heights : [];
  if (!(pageHeight > 0)) return [];
  const usable = pageHeight - headerPt - footerPt;
  if (!(usable > 0) || list.length === 0) return [];
  const pages = [];
  let start = 0;
  let used = 0;
  for (let i = 0; i < list.length; i++) {
    const h = list[i] > 0 ? list[i] : 0;
    if (i === start) {
      used = h;
      continue;
    }
    if (used + h > usable + EPS) {
      pages.push({ from: start, to: i, rows: i - start, heightPt: used });
      start = i;
      used = h;
    } else {
      used += h;
    }
  }
  pages.push({ from: start, to: list.length, rows: list.length - start, heightPt: used });
  if (minRows > 1 && pages.length > 1) {
    const last = pages[pages.length - 1];
    const prev = pages[pages.length - 2];
    if (last.rows < minRows && prev.heightPt + last.heightPt <= usable + EPS) {
      prev.to = last.to;
      prev.rows = prev.to - prev.from;
      prev.heightPt += last.heightPt;
      pages.pop();
    }
  }
  for (const p of pages) p.overflow = p.heightPt > usable + EPS;
  return pages;
}

// 一条龙：测量正文与表头 -> 按高度分页。纯函数，同一输入重放结果相同。
export function planPages(dataRows, {
  pageHeight,
  contentWidth,
  colWidths = [],
  paddingPt = 0,
  lineHeight = 1.2,
  headerRows = [],
  header = 0,
  footerPt = 0,
} = {}) {
  const measured = measureRows(dataRows, { contentWidth, colWidths, paddingPt, lineHeight });
  // 没有给表头行模型时，按 header 行数 × 默认行高估算（只是兜底，多行表头应传 headerRows）
  const headerPt = headerRows?.length
    ? measureHeader(headerRows, { colWidths: measured.colWidths, paddingPt, lineHeight })
    : header * BASE_FONT_PT * 1.2;
  const heights = measured.rows.map((r) => r.heightPt);
  const pages = paginateByHeight(heights, pageHeight, { headerPt, footerPt });
  return { colWidths: measured.colWidths, heights, headerPt, footerPt, pages };
}
