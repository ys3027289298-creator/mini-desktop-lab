
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assign, nextPercent, rankDiff, shouldRollback } from '../src/rollout.mjs';

test('同一用户分流结果稳定', () => {
  assert.deepEqual(assign('u1', 20), assign('u1', 20));
});
test('0% 全部走旧排序', () => {
  assert.equal(assign('u1', 0).variant, 'old');
  assert.equal(assign('u2', 0).variant, 'old');
});
test('100% 全部走新排序', () => {
  assert.equal(assign('u1', 100).variant, 'new');
});
test('桶位在 0 到 99 之间', () => {
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    const { bucket } = assign(id, 50);
    assert.ok(bucket >= 0 && bucket < 100);
  }
});
test('扩量只扩不缩', () => {
  assert.equal(nextPercent(10, 30), 30);
  assert.equal(nextPercent(30, 10), 30);
});
test('回退直接归零', () => {
  assert.equal(nextPercent(30, 0), 0);
});

test('两套排序一致时无差异', () => {
  const list = [{ text: 'a' }, { text: 'b' }];
  assert.equal(rankDiff(list, list).changed, false);
});
test('首位交换能被标出来', () => {
  const legacy = [{ text: 'a' }, { text: 'b' }];
  const typed = [{ text: 'b' }, { text: 'a' }];
  const d = rankDiff(legacy, typed);
  assert.equal(d.changed, true);
  assert.equal(d.moved[0].at, 0);
});

test('指标变好不用回退', () => {
  const r = shouldRollback({ before: 28, after: 4, percent: 20 }, { maxRegression: 0 });
  assert.equal(r.rollback, false);
  assert.equal(r.percent, 20);
});
test('指标劣化超阈值熔断到 0', () => {
  const r = shouldRollback({ before: 10, after: 12, percent: 20 }, { maxRegression: 1 });
  assert.equal(r.rollback, true);
  assert.equal(r.percent, 0);
});
