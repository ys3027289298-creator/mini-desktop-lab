
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, redact, snapshot } from '../src/logging.mjs';

test('info 级别记录 info', () => {
  const l = createLogger({ level: 'info' });
  assert.ok(l.info('x'));
});
test('info 级别过滤 debug', () => {
  const l = createLogger({ level: 'info' });
  assert.equal(l.debug('x'), null);
});
test('未知级别不记录', () => {
  const l = createLogger();
  assert.equal(l.log('trace', 'x'), null);
});
test('超上限轮转', () => {
  const l = createLogger({ maxEntries: 2 });
  l.info('a'); l.info('b'); l.info('c');
  assert.equal(l.entries().length, 2);
  assert.equal(l.entries()[0].msg, 'b');
});
test('按级别计数', () => {
  const l = createLogger();
  l.info('a'); l.error('b');
  assert.equal(l.count('error'), 1);
});
test('带元数据', () => {
  const l = createLogger();
  assert.deepEqual(l.info('m', { k: 1 }).meta, { k: 1 });
});

test('Windows 用户名被打码', () => {
  assert.ok(!redact('C:\\Users\\alice\\a.txt').includes('alice'));
});
test('Linux 家目录被打码', () => {
  assert.ok(!redact('/home/bob/x').includes('bob'));
});
test('邮箱被打码', () => {
  assert.ok(!redact('a@b.com').includes('a@b.com'));
});
test('令牌被打码', () => {
  assert.ok(!redact('Bearer abc.def').includes('abc.def'));
});
test('普通文本不变', () => {
  assert.equal(redact('hello'), 'hello');
});

test('快照只取最后几条', () => {
  const l = createLogger({ maxEntries: 100 });
  for (let i = 0; i < 30; i++) l.info('m' + i);
  assert.equal(snapshot(l.entries(), 5).split('\n').length, 5);
});
test('快照空日志为空串', () => {
  assert.equal(snapshot([], 5), '');
});
