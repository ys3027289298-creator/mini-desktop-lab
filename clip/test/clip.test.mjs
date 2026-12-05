
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFormat, acceptable, push, sensitive, syncable } from '../src/clip.mjs';

test('按偏好顺序取第一个可用格式', () => {
  assert.equal(pickFormat(['text/plain', 'text/html'], ['text/html', 'text/plain']).format, 'text/html');
});
test('没有可用格式', () => {
  assert.equal(pickFormat(['image/png'], ['text/plain']).ok, false);
});
test('大小在限制内', () => {
  assert.equal(acceptable(100).ok, true);
});
test('超过大小限制', () => {
  assert.equal(acceptable(200, { max: 100 }).over, 100);
});
test('首次入历史', () => {
  assert.equal(push([], { hash: 'a' }).added, true);
});
test('与栈顶相同不重复加', () => {
  assert.equal(push([{ hash: 'a' }], { hash: 'a' }).reason, 'same_as_top');
});
test('相同内容移到最前', () => {
  const r = push([{ hash: 'a' }, { hash: 'b' }], { hash: 'b' });
  assert.equal(r.history[0].hash, 'b');
});
test('超过条数丢弃最旧', () => {
  const r = push([{ hash: 'a' }, { hash: 'b' }], { hash: 'c' }, { limit: 2 });
  assert.equal(r.history.length, 2);
  assert.equal(r.dropped.hash, 'b');
});
test('密码框内容被拦', () => {
  assert.equal(sensitive({ fromPasswordField: true }).reason, 'password');
});
test('标记敏感被拦', () => {
  assert.equal(sensitive({ markedSensitive: true }).block, true);
});
test('普通内容放行', () => {
  assert.equal(sensitive({}).block, false);
});
test('敏感的不同步', () => {
  assert.equal(syncable({ sensitive: true }), false);
});
test('普通的可同步', () => {
  assert.equal(syncable({}), true);
});
