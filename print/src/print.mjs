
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
