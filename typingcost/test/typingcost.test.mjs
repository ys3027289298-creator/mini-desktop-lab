
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, compare, pageOf, pageCost, silentChurn } from '../src/typingcost.mjs';

// 五个人各录十笔，旧方案合计 140 次退格（笔均 2.8），新方案 20 次（笔均 0.4）
const oldRuns = Array.from({ length: 5 }, () => ({ items: 10, backspaces: 28 }));
const newRuns = Array.from({ length: 5 }, () => ({ items: 10, backspaces: 4 }));

test('汇总笔均退格', () => {
  const s = summarize(oldRuns, { people: 5 });
  assert.equal(s.items, 50);
  assert.equal(s.backspaces, 140);
  assert.equal(s.perItem, 2.8);
});
test('新方案笔均降到 0.4', () => {
  assert.equal(summarize(newRuns, { people: 5 }).perItem, 0.4);
});
test('空数据不产生除零', () => {
  assert.equal(summarize([], { people: 0 }).perItem, 0);
});

test('对比给出差值与倍数', () => {
  const c = compare(summarize(oldRuns, { people: 5 }), summarize(newRuns, { people: 5 }));
  assert.ok(Math.abs(c.delta - 2.4) < 1e-9);
  assert.ok(Math.abs(c.ratio - 7) < 1e-9);
  assert.equal(c.improved, true);
});
test('对方 0.3 时差距约九倍', () => {
  const rival = summarize([{ items: 10, backspaces: 3 }], { people: 1 });
  const ours = summarize([{ items: 10, backspaces: 28 }], { people: 1 });
  const c = compare(ours, rival);
  assert.ok(Math.abs(c.ratio - 9.333333333333334) < 1e-9);
});
test('基线为零时倍数为无穷大而不是 NaN', () => {
  const c = compare({ perItem: 1 }, { perItem: 0 });
  assert.equal(c.ratio, Infinity);
});

test('首屏候选翻页成本为零', () => {
  assert.equal(pageOf(0), 0);
  assert.equal(pageCost(4), 0);
});
test('第七页之后的候选要翻七屏', () => {
  assert.equal(pageOf(35), 7);
  assert.equal(pageCost(35), 7);
});

test('五人里三人早走且无工单，流失全是静默的', () => {
  const r = silentChurn({ people: 5, left: 3, tickets: 0 });
  assert.equal(r.leftRate, 0.6);
  assert.equal(r.silent, 3);
  assert.equal(r.visible, 0);
});
test('有工单时把可见与静默分开', () => {
  const r = silentChurn({ people: 10, left: 4, tickets: 1 });
  assert.equal(r.silent, 3);
});
