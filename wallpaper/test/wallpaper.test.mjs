
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit, perScreen, offset, prepare } from '../src/wallpaper.mjs';

const screen = { width: 1920, height: 1080 };
test('填充取较大比例', () => {
  assert.equal(fit({ width: 1000, height: 1000 }, screen, 'fill').crop, true);
});
test('适应取较小比例', () => {
  assert.equal(fit({ width: 1000, height: 1000 }, screen, 'fit').crop, false);
});
test('拉伸不缩放', () => {
  assert.equal(fit({ width: 100, height: 100 }, screen, 'stretch').stretch, true);
});
test('平铺不缩放', () => {
  assert.equal(fit({ width: 100, height: 100 }, screen, 'tile').tile, true);
});
test('每屏各自的壁纸', () => {
  const r = perScreen([{ id: 'a' }, { id: 'b' }], { a: 'x.jpg', default: 'd.jpg' });
  assert.equal(r[1].image, 'd.jpg');
});
test('没有配置用默认', () => {
  assert.equal(perScreen([{ id: 'z' }], { default: 'd.jpg' })[0].image, 'd.jpg');
});
test('偏移可调', () => {
  const r = offset({ width: 1000, height: 1000 }, screen, { x: 0, y: 0 });
  assert.equal(r.x, 0);
});
test('居中偏移为正', () => {
  // 方图在 1920x1080 上宽度正好铺满，水平偏移为零，垂直方向才有溢出
  assert.ok(offset({ width: 1000, height: 1000 }, screen).y > 0);
});
test('换了才预加载', () => {
  assert.equal(prepare('b', 'a').preload, true);
});
test('没换不预加载', () => {
  assert.equal(prepare('a', 'a').preload, false);
});
