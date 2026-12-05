
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, retention, verify, latestRestorable } from '../src/backup.mjs';

test('只备变化的文件', () => {
  const r = plan([{ path: 'a', mtime: 100 }, { path: 'b', mtime: 10 }], 50);
  assert.deepEqual(r.files, ['a']);
});
test('累计变化字节', () => {
  const r = plan([{ path: 'a', mtime: 100, size: 30 }], 50);
  assert.equal(r.bytes, 30);
});
test('首次全备', () => {
  assert.equal(plan([{ path: 'a', mtime: 1 }], null).count, 1);
});
test('最近的保留', () => {
  const list = [{ id: 1, at: 1000 }, { id: 2, at: 2000 }];
  const r = retention(list, { keepRecent: 1, keepDaily: 1, keepWeekly: 1 });
  assert.ok(r.keep.includes(2));
});
test('不重复保留同一份', () => {
  const list = [{ id: 1, at: 1000 }];
  const r = retention(list);
  assert.equal(r.keep.filter((x) => x === 1).length, 1);
});
test('校验一致通过', () => {
  assert.equal(verify('abc', 'abc').ok, true);
});
test('长度不同失败', () => {
  assert.equal(verify('ab', 'abc').reason, 'mismatch');
});
test('内容不同失败', () => {
  assert.equal(verify('abc', 'abd').reason, 'mismatch');
});
test('缺值失败', () => {
  assert.equal(verify(null, 'x').reason, 'missing');
});
test('取最新可恢复的', () => {
  const b = [{ id: 1, at: 10, complete: true, verified: true }, { id: 2, at: 20, complete: false, verified: true }];
  assert.equal(latestRestorable(b).id, 1);
});
test('没有可恢复的返回 null', () => {
  assert.equal(latestRestorable([{ id: 1, at: 1, complete: false, verified: false }]), null);
});
