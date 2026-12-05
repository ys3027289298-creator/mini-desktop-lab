
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDumpStore } from '../src/crashdump.mjs';

test('白名单内允许', () => {
  assert.equal(createDumpStore().allowed('stack'), true);
});
test('白名单外拒绝', () => {
  assert.equal(createDumpStore().allowed('user_files'), false);
});
test('添加转储', () => {
  assert.equal(createDumpStore().add({ id: 1, bytes: 100, kinds: ['stack'] }).ok, true);
});
test('含敏感项被拒', () => {
  const r = createDumpStore().add({ id: 1, bytes: 100, kinds: ['user_files'] });
  assert.equal(r.reason, 'not_allowed');
  assert.deepEqual(r.bad, ['user_files']);
});
test('超大小被拒', () => {
  assert.equal(createDumpStore({ maxBytes: 10 }).add({ id: 1, bytes: 100, kinds: [] }).reason, 'too_large');
});
test('超数量淘汰最旧', () => {
  const s = createDumpStore({ maxDumps: 2 });
  s.add({ id: 1, bytes: 1, kinds: [] });
  s.add({ id: 2, bytes: 1, kinds: [] });
  s.add({ id: 3, bytes: 1, kinds: [] });
  assert.equal(s.stats.count, 2);
});
test('待上传列表', () => {
  const s = createDumpStore();
  s.add({ id: 1, bytes: 1, kinds: [] });
  assert.equal(s.pending().length, 1);
});
test('标记上传后从待传移除', () => {
  const s = createDumpStore();
  s.add({ id: 1, bytes: 1, kinds: [] });
  s.markUploaded(1);
  assert.equal(s.pending().length, 0);
});
test('清理只清已上传', () => {
  const s = createDumpStore();
  s.add({ id: 1, bytes: 1, kinds: [] });
  s.add({ id: 2, bytes: 1, kinds: [] });
  s.markUploaded(1);
  assert.equal(s.cleanup(), 1);
  assert.equal(s.stats.count, 1);
});
test('标记不存在的转储返回 false', () => {
  assert.equal(createDumpStore().markUploaded(99), false);
});
