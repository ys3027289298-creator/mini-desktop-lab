
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, conflict, platform, resolve } from '../src/keymap.mjs';

test('解析出键', () => {
  assert.equal(parse('Ctrl+s').key, 's');
});
test('修饰键排序', () => {
  assert.deepEqual(parse('Shift+Ctrl+a').mods, ['ctrl', 'shift']);
});
test('顺序无关文本一致', () => {
  assert.equal(parse('Ctrl+Shift+a').text, parse('Shift+Ctrl+a').text);
});
test('同作用域冲突', () => {
  assert.equal(conflict([{ id: 1, accel: 'Ctrl+a' }, { id: 2, accel: 'ctrl+A' }]).length, 1);
});
test('不同作用域不冲突', () => {
  assert.equal(conflict([{ id: 1, accel: 'Ctrl+a', scope: 'x' }, { id: 2, accel: 'Ctrl+a', scope: 'y' }]).length, 0);
});
test('苹果用 meta', () => {
  assert.deepEqual(platform('mod+s', true).mods, ['meta']);
});
test('其他用 ctrl', () => {
  assert.deepEqual(platform('mod+s', false).mods, ['ctrl']);
});
test('作用域取栈顶', () => {
  assert.equal(resolve(['global', 'editor'], 'Ctrl+a').scope, 'editor');
});
test('空栈用全局', () => {
  assert.equal(resolve([], 'Ctrl+a').scope, 'global');
});
