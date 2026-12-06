
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, matches, conflicts, reserved } from '../src/hotkey.mjs';

test('解析修饰键与主键', () => {
  const r = parse('Ctrl+Shift+K');
  assert.deepEqual(r.mods, ['ctrl', 'shift']);
  assert.equal(r.key, 'k');
});
test('别名归一', () => {
  assert.deepEqual(parse('Cmd+K').mods, ['meta']);
});
test('修饰键顺序不影响结果', () => {
  assert.deepEqual(parse('Shift+Ctrl+K').mods, parse('Ctrl+Shift+K').mods);
});
test('完全一致才匹配', () => {
  assert.equal(matches('Ctrl+K', 'Ctrl+K'), true);
});
test('多按一个修饰键不匹配', () => {
  assert.equal(matches('Ctrl+K', 'Ctrl+Shift+K'), false);
});
test('主键不同不匹配', () => {
  assert.equal(matches('Ctrl+K', 'Ctrl+J'), false);
});
test('检测到冲突', () => {
  assert.equal(conflicts([{ combo: 'Ctrl+K' }], 'Ctrl+K').length, 1);
});
test('无冲突返回空', () => {
  assert.equal(conflicts([{ combo: 'Ctrl+K' }], 'Ctrl+J').length, 0);
});
test('系统保留组合', () => {
  assert.equal(reserved('Ctrl+Space', ['Ctrl+Space']), true);
});
test('非保留组合', () => {
  assert.equal(reserved('Ctrl+K', ['Ctrl+Space']), false);
});
