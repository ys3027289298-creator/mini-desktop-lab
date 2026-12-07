
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hit, accept, total, progress } from '../src/dropzone.mjs';

test('点在区内', () => {
  assert.equal(hit({ x: 10, y: 10 }, { x: 0, y: 0, width: 50, height: 50 }).inside, true);
});
test('点在区外', () => {
  assert.equal(hit({ x: 99, y: 10 }, { x: 0, y: 0, width: 50, height: 50 }).inside, false);
});
test('边界算命中', () => {
  assert.equal(hit({ x: 50, y: 0 }, { x: 0, y: 0, width: 50, height: 50 }).inside, true);
});
test('白名单内接受', () => {
  assert.equal(accept('a.PNG', ['png']).ok, true);
});
test('白名单外拒绝', () => {
  assert.equal(accept('a.exe', ['png']).ok, false);
});
test('取扩展名', () => {
  assert.equal(accept('a.tar.gz', ['gz']).ext, 'gz');
});
test('总大小累加', () => {
  assert.equal(total([{ size: 1048576 }, { size: 1048576 }]).mb, 2);
});
test('空列表为零', () => {
  assert.equal(total([]).bytes, 0);
});
test('进度按字节', () => {
  assert.equal(progress(50, 100).percent, 50);
});
test('进度不超百', () => {
  assert.equal(progress(200, 100).percent, 100);
});
test('大小为零进度为零', () => {
  assert.equal(progress(10, 0).percent, 0);
});
