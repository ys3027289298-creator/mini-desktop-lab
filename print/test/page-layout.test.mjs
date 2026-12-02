// 打印分页：每页容量、按高度分页、超宽处理
//
// 三条结论各自有正反例；另一条是确定性：同一份报表排两次，分页边界逐字相同。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pageCapacity,
  paginate,
  planPrintWidth,
  paginateColumns,
  minReadableScale,
  charWidthEm,
  wrapText,
  measureCell,
  measureRow,
  measureHeader,
  measureRows,
  textRowHeight,
  paginateByHeight,
  planPages,
  BASE_FONT_PT,
} from '../src/print.mjs';

// 模拟一页 A4 的可打印高度（点），表头一行约 1.2 倍字号
const BODY_H = 700;
const HEAD_H = BASE_FONT_PT * 1.2;

// 折行用的行模型：两列，窄列强制折行
function row(text, second = 'x') {
  return { cells: [{ text }, { text: second }] };
}

// ---------------------------------------------------------------------------
// 结论一：每页容量

test('容量扣表头：每页 30 行、1 行表头 → 29 行数据', () => {
  assert.equal(pageCapacity(30, { header: 1 }), 29);
});
test('容量同时扣页脚', () => {
  assert.equal(pageCapacity(30, { header: 1, footer: 2 }), 27);
});
test('多行表头按实际行数扣，不是只扣一行', () => {
  assert.equal(pageCapacity(30, { header: 3 }), 27);
});
test('容量不可能为负，扣光了就是 0', () => {
  assert.equal(pageCapacity(5, { header: 6 }), 0);
});
test('默认分页不再把第 30 行挤到下一页', () => {
  // 30 行/页 + 1 行表头：旧算法按 30 行数据放，实际只放得下 29 行
  const pages = paginate(58, 30, { header: 1 });
  assert.deepEqual(pages.map((p) => p.rows), [29, 29]);
  assert.equal(pages[0].to, 29, '第一页第 30 行不越界');
});
test('分页覆盖首尾且无重叠', () => {
  const pages = paginate(57, 30, { header: 1, footer: 1 });
  let prev = 0;
  for (const p of pages) {
    assert.equal(p.from, prev);
    prev = p.to;
  }
  assert.equal(prev, 57);
});
test('按行数分页在行高变化时会溢出（反例）', () => {
  // 30 行/页里混了 5 行折成 3 行高的；按行数仍算 29 行，高度早已超页
  const total = 29;
  const heights = Array.from({ length: total }, (_, i) => (i % 6 === 0 ? HEAD_H * 8 : HEAD_H));
  assert.ok(heights.reduce((a, b) => a + b, 0) > BODY_H, '这一页按高度放不下');
  assert.equal(paginate(total, 30, { header: 1 }).length, 1, '按行数只分一页');
});

// ---------------------------------------------------------------------------
// 结论二：按高度分页

test('文本按列宽折行，CJK 占一个字号', () => {
  const lines = wrapText('中文中文', 21, BASE_FONT_PT); // 10.5 磅/字，两字一行
  assert.equal(lines.length, 2);
  assert.equal(charWidthEm('中'), 1);
});
test('ASCII 按半个字号估算', () => {
  const lines = wrapText('abcdefgh', BASE_FONT_PT * 4, BASE_FONT_PT);
  assert.equal(charWidthEm('a'), 0.5);
  assert.equal(lines.length, 1, '8 个半宽字符正好放 4 个字宽');
});
test('显式换行保留空行', () => {
  assert.equal(wrapText('a\n\nb', 100, BASE_FONT_PT).length, 3);
});
test('单个字符都比列宽宽时不丢字', () => {
  assert.equal(wrapText('中', 1, BASE_FONT_PT).length, 1);
});
test('折行让单元格变高', () => {
  const wide = measureCell({ text: '短短短' }, { colWidths: [50] });
  const narrow = measureCell({ text: '短短短' }, { colWidths: [12] });
  assert.ok(narrow.heightPt > wide.heightPt);
});
test('跨列单元格按相加后的列宽折行', () => {
  const one = measureCell({ text: '一二三四五' }, { colWidths: [21] });
  const two = measureCell({ text: '一二三四五', colSpan: 2 }, { colWidths: [21, 21] });
  assert.ok(one.lines > two.lines);
});
test('固定高度单元格（图片）按 minHeightPt', () => {
  const m = measureCell({ text: null, minHeightPt: 60 }, { colWidths: [50] });
  assert.equal(m.heightPt, 60);
});
test('行高取该行最高单元格', () => {
  const r = { cells: [{ text: '一行的字' }, { text: '很长的内容'.repeat(5) }] };
  const m = measureRow(r, { colWidths: [100, 60] });
  const tall = measureCell({ text: '很长的内容'.repeat(5) }, { colWidths: [60] });
  assert.equal(m.heightPt, tall.heightPt);
});
test('无列宽时按最长内容分配，总宽等于目标宽度', () => {
  const rows = [row('短', '很长的第二列'), row('中等', 'x')];
  const m = measureRows(rows, { contentWidth: 240 });
  assert.ok(Math.abs(m.colWidths.reduce((a, b) => a + b, 0) - 240) < 1e-6);
});
test('文本行也有高度，不会被量成 0', () => {
  assert.ok(textRowHeight('abc', { width: 100 }) > 0);
});
test('多行表头高度按行累加', () => {
  const h = measureHeader([row('分组一'), row('分组二')], { colWidths: [100, 100] });
  assert.ok(h > HEAD_H * 1.5);
});
test('按高度分页：每页累计高度不超可用高度', () => {
  const pageHeight = 100;
  const headerPt = 20;
  const heights = [30, 30, 30, 30, 30, 30];
  const pages = paginateByHeight(heights, pageHeight, { headerPt });
  for (const p of pages) assert.ok(p.heightPt <= 80 + 1e-6);
  assert.equal(pages.reduce((a, p) => a + p.rows, 0), 6);
});
test('按高度分页：恰好装满时不提前换页', () => {
  const pages = paginateByHeight([40, 40], 80);
  assert.equal(pages.length, 1);
});
test('按高度分页：超出一丁点就换页', () => {
  const pages = paginateByHeight([40, 41], 80);
  assert.equal(pages.length, 2);
});
test('页脚高度从可用高度里扣', () => {
  const pages = paginateByHeight([30, 30, 30], 100, { footerPt: 20 });
  assert.equal(pages.length, 2, '可用 80，两行 60，第三行放不下');
});
test('单行比整页高时单独成页且标 overflow，不丢内容', () => {
  const pages = paginateByHeight([30, 500, 30], 100);
  assert.equal(pages.reduce((a, p) => a + p.rows, 0), 3);
  assert.equal(pages[1].overflow, true);
});
test('尾页孤行并回上一页（并得下才并）', () => {
  // 前两页各 2 行 80，剩最后一页 1 行 20，并回上一页正好 100
  const pages = paginateByHeight([40, 40, 40, 40, 20], 100, { minRows: 2 });
  const last = pages[pages.length - 1];
  assert.ok(last.rows >= 2, '尾页不留孤行');
  assert.equal(pages.length, 2, '孤行并回而不是单独一页');
});
test('高度分页对固定行高的结果和按行数一致', () => {
  const n = 57;
  const heights = Array.from({ length: n }, () => 20);
  const byHeight = paginateByHeight(heights, 20 * 30, { headerPt: 0, minRows: 1 });
  const byCount = paginate(n, 30, { header: 0 });
  assert.deepEqual(byHeight.map((p) => p.rows), byCount.map((p) => p.rows));
});

// 一条龙：测量 + 分页，和手算一致
test('planPages 的表头高度进入可用高度', () => {
  const rows = Array.from({ length: 10 }, () => row('一行的内容'));
  const plan = planPages(rows, { pageHeight: BODY_H, contentWidth: 300, headerRows: [row('表头')] });
  assert.ok(plan.headerPt > 0);
  assert.equal(plan.pages.reduce((a, p) => a + p.rows, 0), 10);
  for (const p of plan.pages) assert.ok(p.heightPt + plan.headerPt <= BODY_H + 1e-6);
});
test('planPages 两行表头比一行表头少放（容量跟着变）', () => {
  const rows = Array.from({ length: 30 }, () => row('短'));
  const one = planPages(rows, { pageHeight: BODY_H, contentWidth: 300, headerRows: [row('表头一')] });
  const two = planPages(rows, { pageHeight: BODY_H, contentWidth: 300, headerRows: [row('表头一'), row('表头二')] });
  assert.ok(two.pages.length >= one.pages.length);
});

// ---------------------------------------------------------------------------
// 结论三：超宽处理

test('缩放下限由最小可读字号定出', () => {
  const s = minReadableScale({ basePt: 10.5, minReadablePt: 7 });
  assert.ok(Math.abs(s - 7 / 10.5) < 1e-9);
});
test('超宽缩放到适应宽度', () => {
  const plan = planPrintWidth(900, 700);
  assert.ok(Math.abs(plan.scale - 700 / 900) < 1e-9);
  assert.equal(plan.fits, true, '缩到 0.78 仍在可读范围');
});
test('横向打印优先用更宽的可用宽度', () => {
  const portrait = planPrintWidth(900, 700);
  const landscape = planPrintWidth(900, 700, { landscapeWidth: 1000 });
  assert.ok(landscape.scale > portrait.scale);
  assert.equal(landscape.scale, 1);
});
test('缩到下限仍放不下 → 走列分页', () => {
  const plan = planPrintWidth(4000, 700);
  assert.equal(plan.scale, minReadableScale());
  assert.equal(plan.needColumnPages, true);
});
test('内容比纸窄不缩', () => {
  assert.equal(planPrintWidth(100, 200).scale, 1);
});
test('列分页覆盖全部列、不重复', () => {
  const r = paginateColumns([100, 100, 100, 100], 150, { min: 0.5 });
  const cols = r.bands.flatMap((b) => b.cols);
  assert.deepEqual(cols, [0, 1, 2, 3]);
});
test('列分页尽量不拆列', () => {
  const r = paginateColumns([100, 100, 100, 100], 150, { min: 0.5 });
  for (const b of r.bands) assert.equal(b.split, false);
});
test('单列本身超一页时单独成带并标记 split', () => {
  const r = paginateColumns([500], 100, { min: 0.5 });
  assert.equal(r.bands.length, 1);
  assert.equal(r.bands[0].split, true, '这一列只能拆，但不丢内容');
});
test('缩放够用时列分页只有一带', () => {
  const r = paginateColumns([100, 100, 50], 200);
  assert.equal(r.bands.length, 1);
  assert.ok(Math.abs(r.scale - 200 / 250) < 1e-9);
});

// ---------------------------------------------------------------------------
// 确定性：同一份报表排两次，结果逐字相同

function sampleReport(n) {
  const texts = ['短', '这是一段需要折行的说明文字，长度随行变化', '中等长度的内容'];
  return Array.from({ length: n }, (_, i) => ({
    cells: [
      { text: `行${i}` },
      { text: texts[i % texts.length].repeat(1 + (i % 2)) },
    ],
  }));
}

test('重排两次得到同样的分页边界', () => {
  const rows = sampleReport(40);
  const a = planPages(rows, { pageHeight: 500, contentWidth: 260, headerRows: [row('表头')] });
  const b = planPages(sampleReport(40), { pageHeight: 500, contentWidth: 260, headerRows: [row('表头')] });
  assert.deepEqual(a, b);
});
test('同一输入重复调用，高度逐项一致', () => {
  const rows = sampleReport(12);
  const a = measureRows(rows, { contentWidth: 200 });
  const b = measureRows(rows, { contentWidth: 200 });
  assert.deepEqual(a, b);
});
test('列分页重放结果一致', () => {
  const widths = [120, 80, 200, 60, 140];
  assert.deepEqual(paginateColumns(widths, 180), paginateColumns(widths, 180));
});

// ---------------------------------------------------------------------------
// 边界：参数非法时不抛异常、不返回半截结果

test('pageHeight 非正返回空', () => {
  assert.deepEqual(paginateByHeight([10, 10], 0), []);
  assert.deepEqual(paginateByHeight([10, 10], -5), []);
});
test('表头页脚加起来超过页高返回空', () => {
  assert.deepEqual(paginateByHeight([10], 100, { headerPt: 60, footerPt: 60 }), []);
});
test('空行集合返回空页', () => {
  assert.deepEqual(paginateByHeight([], 100), []);
});
test('planPages 空报表返回空页但保留列宽', () => {
  const plan = planPages([], { pageHeight: 100, contentWidth: 200, colWidths: [100, 100] });
  assert.deepEqual(plan.pages, []);
  assert.deepEqual(plan.colWidths, [100, 100]);
});
test('纯文本报表按整行宽度折行', () => {
  const rows = ['短行', '这是一段会折行的长文本'.repeat(3)];
  const plan = planPages(rows, { pageHeight: 100, contentWidth: 300, header: 1 });
  const long = plan.heights[1];
  assert.ok(long > plan.heights[0] * 1.5, '长文本折行后更高');
  assert.ok(long < 100, '按 300 点宽度折行不会每字一行');
});
