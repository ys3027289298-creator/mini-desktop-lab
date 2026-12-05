
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conflict, merge, backoff, createQueue } from '../src/sync.mjs';

const base = { rev: 1, hash: 'h1' };
test('只有本地改，本地赢', () => {
  assert.equal(conflict({ rev: 2, hash: 'h2' }, base, base).winner, 'local');
});
test('只有远端改，远端赢', () => {
  assert.equal(conflict(base, { rev: 2, hash: 'h2' }, base).winner, 'remote');
});
test('两边都改但内容相同不算冲突', () => {
  assert.equal(conflict({ rev: 2, hash: 'h9' }, { rev: 2, hash: 'h9' }, base).conflict, false);
});
test('两边都改且不同则冲突', () => {
  assert.equal(conflict({ rev: 2, hash: 'a' }, { rev: 2, hash: 'b' }, base).reason, 'both_changed');
});
test('都没改', () => {
  assert.equal(conflict(base, base, base).winner, 'none');
});
test('本地优先合并', () => {
  assert.equal(merge({ a: 1 }, { a: 2 }, { prefer: 'local' }).a, 1);
});
test('远端优先合并', () => {
  assert.equal(merge({ a: 1 }, { a: 2 }, { prefer: 'remote' }).a, 2);
});
test('只在一侧出现的字段保留', () => {
  assert.equal(merge({ b: 3 }, { a: 2 }).b, 3);
});
test('退避递增', () => {
  const a = backoff(0, { rand: () => 0.5 });
  const b = backoff(3, { rand: () => 0.5 });
  assert.ok(b > a);
});
test('退避不超过上限', () => {
  assert.ok(backoff(20, { maxMs: 1000, rand: () => 1 }) <= 1000);
});
test('队列可合并同类操作', () => {
  const q = createQueue();
  q.push({ key: 'a', coalesce: true, v: 1 });
  assert.equal(q.push({ key: 'a', coalesce: true, v: 2 }).replaced, true);
  assert.equal(q.size, 1);
});
test('不可合并的各自入队', () => {
  const q = createQueue();
  q.push({ key: 'a', coalesce: false });
  q.push({ key: 'a', coalesce: false });
  assert.equal(q.size, 2);
});
test('排空返回全部并按序', () => {
  const q = createQueue();
  q.push({ key: 'a', v: 1 }); q.push({ key: 'b', v: 2 });
  assert.deepEqual(q.drain().map((x) => x.v), [1, 2]);
  assert.equal(q.size, 0);
});
