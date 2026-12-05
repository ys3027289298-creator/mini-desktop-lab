
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, collect, fromUrl, validate, sanitize } from '../src/launch.mjs';

test('解析带值开关', () => {
  assert.equal(parse(['--mode=fast']).flags.mode, 'fast');
});
test('解析无值开关', () => {
  assert.equal(parse(['--verbose']).flags.verbose, true);
});
test('解析短开关', () => {
  assert.equal(parse(['-v']).flags.v, true);
});
test('位置参数单独收集', () => {
  assert.deepEqual(parse(['file.txt']).positional, ['file.txt']);
});
test('多值收集', () => {
  assert.deepEqual(collect(['--tag=a', '--tag=b'], 'tag'), ['a', 'b']);
});
test('无匹配返回空', () => {
  assert.deepEqual(collect(['--x=1'], 'y'), []);
});
test('解析深链', () => {
  assert.equal(fromUrl('app://open?id=7').params.id, '7');
});
test('深链协议', () => {
  assert.equal(fromUrl('app://open').scheme, 'app');
});
test('非法深链不崩', () => {
  assert.equal(fromUrl(':::').ok, false);
});
test('必填齐全', () => {
  assert.equal(validate({ a: 1 }, ['a']).ok, true);
});
test('缺必填报出', () => {
  assert.deepEqual(validate({}, ['a']).missing, ['a']);
});
test('白名单外的键被拒', () => {
  assert.deepEqual(sanitize({ a: 1, b: 2 }, ['a']).rejected, ['b']);
});
test('白名单内的保留', () => {
  assert.equal(sanitize({ a: 1 }, ['a']).flags.a, 1);
});
