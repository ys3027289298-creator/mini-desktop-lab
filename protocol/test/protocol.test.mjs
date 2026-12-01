
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProtocolUrl, ownedBy, sanitizeParams, createRelay } from '../src/protocol.mjs';

test('解析 scheme 与 host', () => {
  const r = parseProtocolUrl('myapp://open/a');
  assert.equal(r.scheme, 'myapp');
  assert.equal(r.host, 'open');
  assert.equal(r.path, '/a');
});
test('解析参数并解码', () => {
  const r = parseProtocolUrl('myapp://open/x?id=1&n=%E5%BC%A0');
  assert.equal(r.params.n, '张');
});
test('非法 url 返回 null', () => {
  assert.equal(parseProtocolUrl('nope'), null);
});
test('只认自己的 scheme', () => {
  assert.equal(ownedBy('myapp://x', 'myapp'), true);
});
test('别的 scheme 不认', () => {
  assert.equal(ownedBy('other://x', 'myapp'), false);
});
test('scheme 大小写无关', () => {
  assert.equal(ownedBy('MyApp://x', 'myapp'), true);
});
test('参数白名单过滤', () => {
  const p = sanitizeParams({ id: '1', evil: 'rm' }, ['id']);
  assert.deepEqual(p, { id: '1' });
});
test('缺失参数不补', () => {
  assert.deepEqual(sanitizeParams({}, ['id']), {});
});

test('首个实例成为主实例', () => {
  assert.equal(createRelay().claim('a').ok, true);
});
test('第二实例转发给主实例', () => {
  const r = createRelay();
  r.claim('a');
  assert.equal(r.claim('b').forwardTo, 'a');
});
test('主实例可收链接', () => {
  const r = createRelay();
  r.claim('a');
  assert.equal(r.push('myapp://x').queued, 1);
});
test('无主实例拒收', () => {
  assert.equal(createRelay().push('x').reason, 'no_owner');
});
test('drain 清空队列', () => {
  const r = createRelay();
  r.claim('a'); r.push('x');
  r.drain();
  assert.deepEqual(r.drain(), []);
});
