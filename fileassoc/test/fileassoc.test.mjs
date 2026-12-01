
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, createSingleInstance, safePath } from '../src/fileassoc.mjs';

test('解析文件参数', () => {
  assert.deepEqual(parseArgs(['/tmp/a.txt']).files, ['/tmp/a.txt']);
});
test('解析连字符参数', () => {
  assert.equal(parseArgs(['--mode=dev']).flags.mode, 'dev');
});
test('布尔开关', () => {
  assert.equal(parseArgs(['--debug']).flags.debug, true);
});
test('解析协议链接', () => {
  assert.deepEqual(parseArgs(['myapp://open?id=1']).urls, ['myapp://open?id=1']);
});
test('普通位置参数', () => {
  assert.deepEqual(parseArgs(['serve']).positional, ['serve']);
});
test('空参数安全', () => {
  assert.deepEqual(parseArgs([]), { flags: {}, positional: [], files: [] });
});

test('首个实例成为主实例', () => {
  assert.equal(createSingleInstance().claim('a').primary, true);
});
test('第二个实例转发给主实例', () => {
  const s = createSingleInstance();
  s.claim('a');
  const r = s.claim('b');
  assert.equal(r.primary, false);
  assert.equal(r.forwardTo, 'a');
});
test('转发参数可被主实例取走', () => {
  const s = createSingleInstance();
  s.claim('a'); s.claim('b');
  s.forward(['--open', 'x']);
  assert.deepEqual(s.drain(), [['--open', 'x']]);
});
test('取走后队列为空', () => {
  const s = createSingleInstance();
  s.claim('a'); s.forward(['x']);
  s.drain();
  assert.deepEqual(s.drain(), []);
});

test('根目录内文件允许', () => {
  assert.equal(safePath('a/b.txt', '/data'), '/data/a/b.txt');
});
test('路径穿越被拒', () => {
  assert.equal(safePath('../../etc/passwd', '/data'), null);
});
test('绝对路径在根外被拒', () => {
  assert.equal(safePath('/etc/passwd', '/data'), null);
});
test('绝对路径在根内允许', () => {
  assert.equal(safePath('/data/x.txt', '/data'), '/data/x.txt');
});
test('空参返回 null', () => {
  assert.equal(safePath('', '/data'), null);
});
