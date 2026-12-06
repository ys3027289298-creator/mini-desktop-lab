
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kind, canPreview, fallback, title } from '../src/preview.mjs';

test('识别图片', () => {
  assert.equal(kind('a.png'), 'image');
});
test('识别文本', () => {
  assert.equal(kind('a.md'), 'text');
});
test('未知类型', () => {
  assert.equal(kind('a.xyz'), 'unknown');
});
test('支持的类型可预览', () => {
  assert.equal(canPreview('a.pdf', 1000).ok, true);
});
test('未知类型不可预览', () => {
  assert.equal(canPreview('a.xyz', 1000).reason, 'unsupported');
});
test('超大文件要确认', () => {
  assert.equal(canPreview('a.pdf', 1e9).reason, 'too_large');
});
test('文本降级给前若干字节', () => {
  assert.equal(fallback('text', 1000).mode, 'firstBytes');
});
test('大文本降级给图标', () => {
  assert.equal(fallback('text', 1e7).mode, 'icon');
});
test('其他类型给图标', () => {
  assert.equal(fallback('image', 100).mode, 'icon');
});
test('标题取文件名', () => {
  assert.equal(title('/a/b/c.txt'), 'c.txt');
});
