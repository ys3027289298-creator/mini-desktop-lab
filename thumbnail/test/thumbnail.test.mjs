
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit, cacheKey, dedupe, retryPolicy } from '../src/thumbnail.mjs';

test('等比缩放到盒子里', () => {
  const r = fit(1000, 500, 200);
  assert.equal(r.width, 200);
});
test('高图按高缩放', () => {
  const r = fit(500, 1000, 200);
  assert.equal(r.height, 200);
});
test('保持宽高比', () => {
  const r = fit(1000, 500, 200);
  assert.equal(r.width / r.height, 2);
});
test('最小一像素', () => {
  assert.ok(fit(1, 1000, 200).width >= 1);
});
test('缓存键含修改时间', () => {
  assert.notEqual(cacheKey('a', 1, 1), cacheKey('a', 2, 1));
});
test('缓存键含大小', () => {
  assert.notEqual(cacheKey('a', 1, 1), cacheKey('a', 1, 2));
});
test('重复请求被去重', () => {
  assert.equal(dedupe([{ path: 'a', mtime: 1, size: 1 }, { path: 'a', mtime: 1, size: 1 }]).length, 1);
});
test('不同版本不去重', () => {
  assert.equal(dedupe([{ path: 'a', mtime: 1, size: 1 }, { path: 'a', mtime: 2, size: 1 }]).length, 2);
});
test('失败一次可重试', () => {
  assert.equal(retryPolicy(0).retry, true);
});
test('超过次数放弃', () => {
  assert.equal(retryPolicy(2).reason, 'give_up');
});
test('重试延迟递增', () => {
  assert.ok(retryPolicy(1).delayMs > retryPolicy(0).delayMs);
});
