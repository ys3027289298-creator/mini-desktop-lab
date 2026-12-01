
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAccelerator, canonical, toPlatform, createRegistry } from '../src/shortcut.mjs';

test('解析修饰键与主键', () => {
  assert.deepEqual(parseAccelerator('Ctrl+Shift+A'), { mods: ['ctrl', 'shift'], key: 'a' });
});
test('别名归一', () => {
  assert.deepEqual(parseAccelerator('Cmd+Q').mods, ['meta']);
});
test('大小写无关', () => {
  assert.equal(canonical('CTRL+a'), canonical('ctrl+A'));
});
test('修饰键顺序无关', () => {
  assert.equal(canonical('Shift+Ctrl+B'), canonical('Ctrl+Shift+B'));
});
test('空串返回 null', () => {
  assert.equal(parseAccelerator(''), null);
});
test('两个主键非法', () => {
  assert.equal(parseAccelerator('Ctrl+A+B'), null);
});
test('只有主键也可用', () => {
  assert.deepEqual(parseAccelerator('F5'), { mods: [], key: 'f5' });
});
test('mac 上 ctrl 映射成 meta', () => {
  assert.deepEqual(toPlatform('Ctrl+K', 'darwin').mods, ['meta']);
});
test('linux 上 meta 映射成 ctrl', () => {
  assert.deepEqual(toPlatform('Cmd+K', 'linux').mods, ['ctrl']);
});

test('注册成功', () => {
  assert.equal(createRegistry().register('Ctrl+A', () => {}).ok, true);
});
test('同组合冲突', () => {
  const r = createRegistry();
  r.register('Ctrl+A', () => {});
  assert.equal(r.register('ctrl+a', () => {}).reason, 'conflict');
});
test('非法组合被拒', () => {
  assert.equal(createRegistry().register('', () => {}).reason, 'invalid');
});
test('触发调用处理函数', () => {
  const r = createRegistry();
  let n = 0;
  r.register('Ctrl+B', () => n++);
  assert.equal(r.trigger('Ctrl+B').fired, true);
  assert.equal(n, 1);
});
test('未注册不触发', () => {
  assert.equal(createRegistry().trigger('Ctrl+Z').fired, false);
});
test('注销后不触发', () => {
  const r = createRegistry();
  r.register('Ctrl+C', () => {});
  r.unregister('Ctrl+C');
  assert.equal(r.trigger('Ctrl+C').fired, false);
});
test('列表有序', () => {
  const r = createRegistry();
  r.register('Ctrl+B', () => {});
  r.register('Ctrl+A', () => {});
  assert.deepEqual(r.list(), ['ctrl+a', 'ctrl+b']);
});
