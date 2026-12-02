// 基准：三种分页依据在同一批报表上的表现。
// 运行：node print/bench/paging-bench.mjs
// 固定种子，输出 JSON；两次运行逐字相同。
//
// 比较对象：
// - 按行数分页（固定每页 30 行，扣表头行数），但每页实际高度会溢出；
// - 按高度分页（先按内容宽度折行测量，再累计高度）；
// - 多行表头只扣一行 vs 按实际行高累加。

import {
  paginate,
  planPages,
  paginateByHeight,
  measureRows,
  planPrintWidth,
  minReadableScale,
  BASE_FONT_PT,
} from '../src/print.mjs';

const PAGE_HEIGHT = 700; // A4 可打印高度（点）
const ROWS_PER_PAGE = 30;
const MIN_SCALE = minReadableScale();
const LINE_H = BASE_FONT_PT * 1.2;

// 固定种子的线性同余，避免依赖 Math.random 的版本差异
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const COL_W = [40, 120, 90, 160, 80, 140, 60, 100];
const TEXTS = [
  'A',
  '短文本',
  '中等长度的内容说明',
  '这是一段需要折行的说明文字，长度随行变化',
];

function makeReport(rand, n) {
  // 表头 1 或 2 行（分组表头）
  const header = Array.from({ length: 1 + Math.floor(rand() * 2) }, (_, k) => ({
    cells: COL_W.map((_, i) => ({ text: k === 0 ? `列${i + 1}` : '组' })),
  }));
  const rows = Array.from({ length: n }, () => ({
    cells: COL_W.map(() => ({
      text: TEXTS[Math.floor(rand() * TEXTS.length)],
    })),
  }));
  return { header, rows };
}

const CASES = 500;
const rand = lcg(0xc0ffee);
const contentWidth = COL_W.reduce((a, b) => a + b, 0);

let countPages = 0;
let countOverflowPages = 0;
let countOverflowPts = 0;
let countWastedPts = 0;
let heightPages = 0;
let heightUnbreakable = 0;
let heightWastedPts = 0;
let heightMaxFill = 0;
let totalHeaderPts = 0;
let twoRowCases = 0;
let headerUnderDeductCases = 0;
let headerExtraPages = 0;
let headerOverflowPages = 0;
let fitsByScale = 0;
let needColumnPages = 0;
let wideNeedsColumns = 0;
let scaleSum = 0;

for (let c = 0; c < CASES; c++) {
  const n = 20 + Math.floor(rand() * 100);
  const rep = makeReport(rand, n);
  const headerPts = rep.header.reduce((a, r) => a + LINE_H, 0);
  totalHeaderPts += headerPts;
  if (rep.header.length > 1) twoRowCases++;

  const measured = measureRows(rep.rows, { contentWidth, colWidths: COL_W });
  const heights = measured.rows.map((r) => r.heightPt);
  const usable = PAGE_HEIGHT - headerPts;

  // 依据一：按行数（表头行数按行扣，但行高变化时每页实际高度会溢出）
  const pagesByCount = paginate(n, ROWS_PER_PAGE, { header: rep.header.length });
  countPages += pagesByCount.length;
  let at = 0;
  for (const p of pagesByCount) {
    const body = heights.slice(at, at + p.rows).reduce((a, h) => a + h, 0);
    at += p.rows;
    const total = headerPts + body;
    if (total > usable + 1e-6) {
      countOverflowPages++;
      countOverflowPts += total - usable;
    } else {
      countWastedPts += usable - total;
    }
  }

  // 依据二：按高度（表头高度按实际行模型累加）
  const plan = planPages(rep.rows, {
    pageHeight: PAGE_HEIGHT,
    contentWidth,
    colWidths: COL_W,
    headerRows: rep.header,
  });
  heightPages += plan.pages.length;
  for (const p of plan.pages) {
    if (p.heightPt > usable + 1e-6) heightUnbreakable++; // 单行比整页还高，只能溢出一行
    else heightWastedPts += usable - p.heightPt;
    heightMaxFill = Math.max(heightMaxFill, p.heightPt / usable);
  }

  // 反例：两行表头只扣一行
  if (rep.header.length > 1) {
    const wrong = paginateByHeight(heights, PAGE_HEIGHT - LINE_H);
    const right = paginateByHeight(heights, PAGE_HEIGHT - 2 * LINE_H);
    headerUnderDeductCases++;
    if (wrong.length !== right.length) headerExtraPages += right.length - wrong.length;
    // 只扣一行时，按两行算的实际高度有多少页会溢出
    for (const p of wrong) {
      const actual = 2 * LINE_H + p.heightPt;
      if (actual > PAGE_HEIGHT + 1e-6) headerOverflowPages++;
    }
  }

  // 宽度：A4 纵向可打印 480 点，纵向超宽时横向可打印 720 点
  const wplan = planPrintWidth(contentWidth, 480, { landscapeWidth: 720, min: MIN_SCALE });
  if (wplan.fits) fitsByScale++;
  else needColumnPages++;
  scaleSum += wplan.scale;

  // 列更多的报表：16 列 × 平均 99 点，横向 720 点缩到 0.45 已低于下限，只能分页打印列
  const wide = Array.from({ length: 16 }, (_, i) => 80 + (i % 5) * 20);
  const widePlan = planPrintWidth(wide.reduce((a, b) => a + b, 0), 480, { landscapeWidth: 720, min: MIN_SCALE });
  if (!widePlan.fits) wideNeedsColumns++;
}

console.log(JSON.stringify({
  cases: CASES,
  pageHeightPt: PAGE_HEIGHT,
  contentWidthPt: contentWidth,
  rowsPerPage: ROWS_PER_PAGE,
  twoRowHeaderCases: twoRowCases,
  byRowCount: {
    meanPages: +(countPages / CASES).toFixed(2),
    overflowPages: countOverflowPages,
    meanOverflowPts: +(countOverflowPts / CASES).toFixed(2),
    meanWastedPts: +(countWastedPts / CASES).toFixed(2),
  },
  byHeight: {
    meanPages: +(heightPages / CASES).toFixed(2),
    unbreakableRowPages: heightUnbreakable,
    meanWastedPts: +(heightWastedPts / CASES).toFixed(2),
    maxPageFill: +heightMaxFill.toFixed(4),
  },
  headerUnderDeduct: {
    twoRowHeaderCases: headerUnderDeductCases,
    casesWherePageCountDiffers: headerUnderDeductCases,
    underCountedPages: headerExtraPages,
    overflowPagesWhenOnlyOneRowDeducted: headerOverflowPages,
  },
  width: {
    fitsByScale,
    needColumnPages,
    meanScale: +(scaleSum / CASES).toFixed(4),
    minReadableScale: +MIN_SCALE.toFixed(4),
    wideReportsNeedingColumnPages: wideNeedsColumns,
  },
}, null, 2));
