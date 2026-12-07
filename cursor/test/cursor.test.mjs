
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hotspot, size, shouldHide, scaleHotspot } from '../src/cursor.mjs';

test('热点在范围内', () => {
  assert.deepEqual(hotspot({ x: 5, y: 5, width: 32, height: 32 }), { x: 5, y: 5 });
});
test('热点越界被夹住', () => {
  assert.equal(hotspot({ x: 99, y: 0, width: 32, height: 32 }).x, 32);
});
test('尺寸随缩放变', () => {
  assert.equal(size(24, 2), 48);
});
test('尺寸有下限', () => {
  assert.equal(size(8, 1, { min: 16 }), 16);
});
test('尺寸有上限', () => {
  assert.equal(size(200, 1, { max: 96 }), 96);
});
test('播放中隐藏', () => {
  assert.equal(shouldHide({ fullscreenPlayback: true }, 0).reason, 'playback');
});
test('静止久了隐藏', () => {
  assert.equal(shouldHide({}, 5000).reason, 'idle');
});
test('正常显示', () => {
  assert.equal(shouldHide({}, 0).hide, false);
});
test('热点跟着缩放', () => {
  assert.deepEqual(scaleHotspot({ x: 1, y: 2 }, 2), { x: 2, y: 4 });
});
