
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tryAcquire, forward, drainUnique, activateAction, launchDecision } from '../src/singleinstance.mjs';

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

test('拿到锁才允许启动新实例', () => {
  const r = launchDecision({ ok: true, owner: 1 }, ['myapp://x'], []);
  assert.equal(r.action, 'start');
});
test('锁被占时转交链接且不开第二窗口', () => {
  const q = [];
  const r = launchDecision({ ok: false, holder: 9 }, ['myapp://open/doc/1'], q);
  assert.equal(r.action, 'hand_off');
  assert.equal(r.holder, 9);
  assert.equal(r.forwarded, 1);
  assert.deepEqual(q, ['myapp://open/doc/1']);
});
test('转交时激活已有窗口', () => {
  const r = launchDecision({ ok: false, holder: 9 }, ['x'], [], { hasVisibleWindow: true });
  assert.equal(r.activate, 'focus');
});
test('旧窗口不可见时先恢复再聚焦', () => {
  const r = launchDecision({ ok: false, holder: 9 }, ['x'], [], { hasVisibleWindow: false });
  assert.equal(r.activate, 'restore_and_focus');
});
test('非法参数在入口被拒，不进入转交队列', () => {
  const r = launchDecision({ ok: false, holder: 9 }, 'x', []);
  assert.equal(r.action, 'reject');
});
