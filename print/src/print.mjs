
// 打印：分页、页边距、缩放、打印预览的行数
export function paginate(totalRows, rowsPerPage, { header = 1 } = {}) {
  if (rowsPerPage <= 0) return [];
  const usable = Math.max(1, rowsPerPage - header);
  const pages = [];
  for (let i = 0; i < totalRows; i += usable) {
    pages.push({ from: i, to: Math.min(totalRows, i + usable) });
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

// 打印的物理密度只由打印机分辨率和打印缩放决定，与屏幕校准完全是两条路径，
// 屏幕上校准出的值绝不能直接拿来用于打印
export function printDpi(printerDpi, printScale) {
  if (!(printerDpi > 0) || !(printScale > 0)) return 0;
  return printerDpi * printScale;
}

// 打印路径的毫米转像素：按打印密度单独换算
export function mmToPrintPx(mm, printerDpi, printScale) {
  if (!(mm > 0)) return 0;
  return (mm / 25.4) * printDpi(printerDpi, printScale);
}

// 反向：打印位图的像素跨度对应多少毫米，用于核对打印件实物尺寸
export function printPxToMm(px, printerDpi, printScale) {
  const dpi = printDpi(printerDpi, printScale);
  if (!(px > 0) || dpi === 0) return 0;
  return (px / dpi) * 25.4;
}

// 同一物理长度在屏幕和打印上的像素数不同，混用就是超差事故
export function screenAndPrintPixels(mm, screenPhysicalDpi, printerDpi, printScale) {
  const screen = (mm / 25.4) * screenPhysicalDpi;
  const printed = mmToPrintPx(mm, printerDpi, printScale);
  return { screen, printed };
}
