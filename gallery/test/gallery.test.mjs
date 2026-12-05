
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit, pan, preload, zoomSteps } from '../src/gallery.mjs';

test('contain 取较小比例', () => {
  const r = fit({ width: 200, height: 100 }, { width: 400, height: 400 });
  assert.equal(r.scale, 2);
});
test('cover 取较大比例', () => {
  const r = fit({ width: 200, height: 100 }, { width: 400, height: 400 }, { mode: 'cover' });
  assert.equal(r.scale, 4);
});
test('缩放后尺寸等比', () => {
  const r = fit({ width: 100, height: 100 }, { width: 200, height: 100 });
  assert.equal(r.width, r.height);
});
test('内容小于视口时不能平移', () => {
  const r = pan({ x: 100, y: 100 }, { width: 50, height: 50 }, { width: 200, height: 200 });
  assert.deepEqual(r, { x: 0, y: 0 });
});
test('平移被边界夹住', () => {
  const r = pan({ x: 9999, y: 0 }, { width: 400, height: 100 }, { width: 200, height: 100 });
  assert.equal(r.x, 100);
});
test('预加载当前与左右', () => {
  assert.deepEqual(preload(1, 5).sort(), [0, 1, 2]);
});
test('首张不越界', () => {
  assert.deepEqual(preload(0, 5), [0, 1]);
});
test('末张不越界', () => {
  assert.deepEqual(preload(4, 5), [3, 4]);
});
test('缩放档位递增', () => {
  const s = zoomSteps(1000, 100);
  assert.ok(s[s.length - 1] > s[0]);
});
test('档位数量正确', () => {
  assert.equal(zoomSteps(1000, 100).length, 5);
});
test('最大档不超过两倍适应比例', () => {
  const s = zoomSteps(1000, 100, { maxFactor: 2 });
  assert.ok(Math.abs(s[s.length - 1] - 200) < 1e-9);
});
