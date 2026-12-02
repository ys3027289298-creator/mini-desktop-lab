
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPolicy, checkArgs } from '../src/sandbox.mjs';

test('白名单内放行', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.check('fs.read').ok, true);
});
test('白名单外拒绝', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.check('fs.write').reason, 'not_allowed');
});
test('显式拒绝优先', () => {
  const p = createPolicy({ allow: ['fs.write'], deny: ['fs.write'] });
  assert.equal(p.check('fs.write').reason, 'denied');
});
test('空白名单允许所有', () => {
  assert.equal(createPolicy().check('anything').ok, true);
});
test('路径在根内放行', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.checkPath('fs.read', '/data/a.txt', ['/data']).ok, true);
});
test('路径穿越被拒', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.checkPath('fs.read', '../etc/passwd', ['/data']).reason, 'bad_path');
});
test('根外路径被拒', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.checkPath('fs.read', '/etc/passwd', ['/data']).reason, 'outside_root');
});
test('能力不足先拦', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.checkPath('shell', '/data/a', ['/data']).reason, 'not_allowed');
});
test('授权后可访问', () => {
  const p = createPolicy({ allow: [] });
  p.revoke('net');
  p.grant('net');
  assert.equal(p.check('net').ok, true);
});

test('参数类型匹配', () => {
  assert.equal(checkArgs({ a: 'string', b: 'number' }, { a: 'x', b: 1 }).ok, true);
});
test('缺失参数不算错', () => {
  assert.equal(checkArgs({ a: 'string' }, {}).ok, true);
});
test('类型不符被列出', () => {
  const r = checkArgs({ a: 'string' }, { a: 1 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad, ['a']);
});
