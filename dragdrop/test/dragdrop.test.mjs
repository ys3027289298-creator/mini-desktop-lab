
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, normalizePath, hitZone, batch } from '../src/dragdrop.mjs';

test('识别图片', () => {
  assert.deepEqual(classify(['a.png', 'b.jpg']), ['image']);
});
test('识别多类型', () => {
  assert.deepEqual(classify(['a.png', 'b.txt']).sort(), ['image', 'text']);
});
test('未知扩展归 other', () => {
  assert.deepEqual(classify(['a.xyz']), ['other']);
});
test('无扩展归 other', () => {
  assert.deepEqual(classify(['LICENSE']), ['other']);
});
test('空列表返回空', () => {
  assert.deepEqual(classify([]), []);
});

test('统一分隔符', () => {
  assert.equal(normalizePath('a\\\\b\\\\c.txt'), 'a/b/c.txt');
});
test('去掉前导 ./', () => {
  assert.equal(normalizePath('./a/b'), 'a/b');
});
test('合并重复斜杠', () => {
  assert.equal(normalizePath('a///b'), 'a/b');
});
test('去掉尾部斜杠', () => {
  assert.equal(normalizePath('a/b/'), 'a/b');
});
test('拒绝路径穿越', () => {
  assert.equal(normalizePath('../x'), null);
});
test('空值返回 null', () => {
  assert.equal(normalizePath(''), null);
});

test('点在区域内', () => {
  assert.equal(hitZone(10, 10, { x: 0, y: 0, w: 20, h: 20 }), true);
});
test('点在区域外', () => {
  assert.equal(hitZone(30, 10, { x: 0, y: 0, w: 20, h: 20 }), false);
});
test('边界点算命中', () => {
  assert.equal(hitZone(20, 20, { x: 0, y: 0, w: 20, h: 20 }), true);
});
test('零尺寸不算命中', () => {
  assert.equal(hitZone(0, 0, { x: 0, y: 0, w: 0, h: 20 }), false);
});

test('分批', () => {
  assert.deepEqual(batch([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
test('非法尺寸返回空', () => {
  assert.deepEqual(batch([1, 2], 0), []);
});
