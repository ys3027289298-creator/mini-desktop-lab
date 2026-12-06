
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { record, byDay, prune, search } from '../src/history.mjs';

test('追加新记录', () => {
  assert.equal(record([], { url: 'a', at: 1 }).list.length, 1);
});
test('连续同一地址合并', () => {
  const r = record([{ url: 'a', at: 1 }], { url: 'a', at: 2 });
  assert.equal(r.merged, true);
});
test('合并后计数增加', () => {
  const r = record([{ url: 'a', at: 1, visits: 1 }], { url: 'a', at: 2 });
  assert.equal(r.list[0].visits, 2);
});
test('不同地址不合并', () => {
  assert.equal(record([{ url: 'a', at: 1 }], { url: 'b', at: 2 }).merged, false);
});
test('超过上限丢弃最旧', () => {
  const list = Array.from({ length: 3 }, (_, i) => ({ url: 'u' + i, at: i }));
  assert.equal(record(list, { url: 'z', at: 9 }, { limit: 3 }).list.length, 3);
});
test('按天分组', () => {
  const r = byDay([{ at: Date.UTC(2026, 0, 1) }, { at: Date.UTC(2026, 0, 2) }]);
  assert.equal(r.length, 2);
});
test('清理旧记录', () => {
  const r = prune([{ at: 0 }], 100 * 86400000, { keepDays: 90 });
  assert.equal(r.length, 0);
});
test('常访问的旧记录保留', () => {
  const r = prune([{ at: 0, visits: 9 }], 100 * 86400000, { keepDays: 90 });
  assert.equal(r.length, 1);
});
test('按标题搜索', () => {
  assert.equal(search([{ title: 'Hello', url: 'u' }], 'hello').length, 1);
});
test('按网址搜索', () => {
  assert.equal(search([{ title: 'x', url: 'https://abc.com' }], 'abc').length, 1);
});
test('空查询返回全部', () => {
  assert.equal(search([{ title: 'a' }, { title: 'b' }], '').length, 2);
});
