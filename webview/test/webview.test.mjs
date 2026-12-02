
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldIntercept, isExternalProtocol, canInject, sameOrigin } from '../src/webview.mjs';

const rules = { allowPrefixes: ['https://app.local'], denyPrefixes: ['https://ads.'] };
test('允许前缀内放行', () => {
  assert.equal(shouldIntercept('https://app.local/x', rules), 'allow');
});
test('拒绝前缀拦截', () => {
  assert.equal(shouldIntercept('https://ads.x/y', rules), 'deny');
});
test('拒绝优先于允许', () => {
  const r = { allowPrefixes: ['https://a'], denyPrefixes: ['https://a/bad'] };
  assert.equal(shouldIntercept('https://a/bad', r), 'deny');
});
test('未匹配算外链', () => {
  assert.equal(shouldIntercept('https://other.com', rules), 'external');
});
test('file 协议是外链协议', () => {
  assert.equal(isExternalProtocol('file:///etc/passwd'), true);
});
test('http 不是外链协议', () => {
  assert.equal(isExternalProtocol('http://a.com'), false);
});
test('无协议返回 false', () => {
  assert.equal(isExternalProtocol('/relative/path'), false);
});
test('白名单 origin 可注入', () => {
  assert.equal(canInject('https://app.local', ['https://app.local']), true);
});
test('非白名单拒绝注入', () => {
  assert.equal(canInject('https://evil.com', ['https://app.local']), false);
});
test('同 origin 判等', () => {
  assert.equal(sameOrigin('https://a.com/x', 'https://a.com/y'), true);
});
test('子域不算同 origin', () => {
  assert.equal(sameOrigin('https://x.a.com', 'https://a.com'), false);
});
test('伪造域不算同 origin', () => {
  assert.equal(sameOrigin('https://a.com.evil.com', 'https://a.com'), false);
});
