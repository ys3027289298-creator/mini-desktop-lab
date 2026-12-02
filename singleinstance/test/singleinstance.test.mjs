
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tryAcquire, forward, drainUnique, activateAction } from '../src/singleinstance.mjs';

test('无锁可获取', () => {
  assert.equal(tryAcquire(null, { staleMs: 100, now: 0 }).ok, true);
});
test('有锁被占', () => {
  assert.equal(tryAcquire({ pid: 9, at: 50 }, { staleMs: 100, now: 60 }).ok, false);
});
test('锁过期可接管', () => {
  const r = tryAcquire({ pid: 9, at: 0 }, { staleMs: 100, now: 500 });
  assert.equal(r.tookOver, true);
});
test('被占时给出持有者', () => {
  assert.equal(tryAcquire({ pid: 7, at: 50 }, { staleMs: 100, now: 60 }).holder, 7);
});

test('转交参数', () => {
  const q = [];
  assert.equal(forward(['--open', 'x'], q).forwarded, 2);
  assert.equal(q.length, 2);
});
test('非法参数被拒', () => {
  assert.equal(forward('x', []).reason, 'bad_args');
});
test('取出后队列清空', () => {
  const q = ['a'];
  drainUnique(q);
  assert.equal(q.length, 0);
});
test('重复参数只处理一次', () => {
  const q = ['a', 'a', 'b'];
  assert.deepEqual(drainUnique(q), ['a', 'b']);
});

test('有可见窗口只聚焦', () => {
  assert.equal(activateAction(true), 'focus');
});
test('无窗口要先恢复', () => {
  assert.equal(activateAction(false), 'restore_and_focus');
});
