
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sign, verify, verifyWithTime, compareVersion } from '../src/signature.mjs';

test('摘要确定', () => {
  assert.equal(digest('abc'), digest('abc'));
});
test('摘要随内容变', () => {
  assert.notEqual(digest('abc'), digest('abd'));
});
test('签名可校验', () => {
  const s = sign('pkg', 'k1');
  assert.equal(verify('pkg', s, 'k1'), true);
});
test('内容被改则校验失败', () => {
  const s = sign('pkg', 'k1');
  assert.equal(verify('pkg2', s, 'k1'), false);
});
test('密钥不对则失败', () => {
  const s = sign('pkg', 'k1');
  assert.equal(verify('pkg', s, 'k2'), false);
});
test('无密钥返回 null', () => {
  assert.equal(sign('pkg', null), null);
});
test('无签名校验失败', () => {
  assert.equal(verify('pkg', null, 'k1'), false);
});

function clock() { let t = 1000000; return { now: () => t, tick: (ms) => { t += ms; } }; }
test('时间戳在窗口内通过', () => {
  const c = clock();
  const s = sign('pkg', 'k');
  assert.equal(verifyWithTime('pkg', s, 'k', c.now(), { now: c.now }).ok, true);
});
test('时间戳过期', () => {
  const c = clock();
  const s = sign('pkg', 'k');
  const ts = c.now();
  c.tick(120000);
  assert.equal(verifyWithTime('pkg', s, 'k', ts, { now: c.now }).reason, 'expired');
});
test('未来时间戳被拒', () => {
  const c = clock();
  const s = sign('pkg', 'k');
  assert.equal(verifyWithTime('pkg', s, 'k', c.now() + 120000, { now: c.now }).reason, 'future');
});
test('签名错先报', () => {
  const c = clock();
  assert.equal(verifyWithTime('pkg', 'bad', 'k', c.now(), { now: c.now }).reason, 'bad_sig');
});

test('版本比较', () => {
  assert.equal(compareVersion('1.2.3', '1.2.4'), -1);
  assert.equal(compareVersion('2.0.0', '1.9.9'), 1);
  assert.equal(compareVersion('1.0', '1.0.0'), 0);
});
