
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, createSingleInstance, safePath, REGISTRATION_OPTIONS, rankRegistration, chooseRegistration } from '../src/fileassoc.mjs';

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

test('系统协议表的可达场景多于文件类型关联', () => {
  const ranked = rankRegistration();
  assert.equal(ranked[0].id, 'system-protocol');
  assert.ok(ranked[0].reachCount > ranked[1].reachCount);
});
test('排序指标：先按可达场景数降序', () => {
  const ranked = rankRegistration([
    { id: 'a', reach: [1, 2], entries: 1 },
    { id: 'b', reach: [1, 2, 3], entries: 4 },
  ]);
  assert.equal(ranked[0].id, 'b');
});
test('可达场景并列时按注册项数升序', () => {
  const ranked = rankRegistration([
    { id: 'a', reach: [1, 2], entries: 4 },
    { id: 'b', reach: [1, 2], entries: 1 },
  ]);
  assert.equal(ranked[0].id, 'b');
});
test('选型结论选系统协议表并附两个指标', () => {
  const c = chooseRegistration();
  assert.equal(c.choose, 'system-protocol');
  const proto = c.ranked.find((o) => o.id === 'system-protocol');
  const assoc = c.ranked.find((o) => o.id === 'file-type-association');
  assert.ok(proto.reachCount >= assoc.reachCount);
  assert.ok(c.reason.includes('reach'));
});
test('两种方式的场景数与注册项数可直接核对', () => {
  const map = Object.fromEntries(REGISTRATION_OPTIONS.map((o) => [o.id, o]));
  assert.equal(map['system-protocol'].reach.length, 5);
  assert.equal(map['file-type-association'].reach.length, 1);
  assert.equal(map['system-protocol'].entries, 1);
});
