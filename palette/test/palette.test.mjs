
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, rank, executable, groupByCategory } from '../src/palette.mjs';

test('空查询全部命中', () => {
  assert.equal(score('', 'abc').ok, true);
});
test('完全命中', () => {
  assert.equal(score('abc', 'abc').ok, true);
});
test('不命中', () => {
  assert.equal(score('x', 'abc').ok, false);
});
test('分散命中也算', () => {
  assert.equal(score('ac', 'abc').ok, true);
});
test('连续命中分数更高', () => {
  assert.ok(score('ab', 'abc').score > score('ac', 'abc').score);
});
test('词首命中加分', () => {
  assert.ok(score('b', 'a-b').score > score('b', 'aab').score);
});
test('排序按分数', () => {
  const r = rank([{ id: 1, title: 'xyzabc' }, { id: 2, title: 'abc' }], 'abc');
  assert.equal(r[0].id, 2);
});
test('同分按最近使用', () => {
  const rec = new Map([[1, 100], [2, 200]]);
  const r = rank([{ id: 1, title: 'ab' }, { id: 2, title: 'ab' }], 'ab', rec);
  assert.equal(r[0].id, 2);
});
test('禁用的不可执行', () => {
  assert.equal(executable({ disabled: true }).reason, 'disabled');
});
test('上下文不满足不可执行', () => {
  assert.equal(executable({ when: () => false }).reason, 'context');
});
test('正常的可执行', () => {
  assert.equal(executable({}).ok, true);
});
test('按给定组序排列', () => {
  const g = groupByCategory([{ category: 'b' }, { category: 'a' }], ['a', 'b']);
  assert.deepEqual(g.map((x) => x.category), ['a', 'b']);
});
test('未在组序中的排最后', () => {
  const g = groupByCategory([{ category: 'z' }, { category: 'a' }], ['a']);
  assert.equal(g[1].category, 'z');
});
