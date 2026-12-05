
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { place, layer, canEnter, clampSize } from '../src/pip.mjs';

const area = { width: 1000, height: 800 };
test('正常位置', () => {
  assert.deepEqual(place({ x: 100, y: 100, width: 200, height: 120 }, area), { x: 100, y: 100 });
});
test('超出右边界夹回', () => {
  const r = place({ x: 990, y: 0, width: 200, height: 120 }, area);
  assert.ok(r.x + 200 <= area.width);
});
test('超出上边界留边距', () => {
  assert.equal(place({ x: 0, y: -50, width: 200, height: 120 }, area).y, 16);
});
test('不压保留区可显示', () => {
  assert.equal(layer({ x: 0, y: 0, width: 10, height: 10 }, [{ x: 500, y: 500, width: 100, height: 100 }]).blocked, false);
});
test('压住保留区要移动', () => {
  const r = layer({ x: 0, y: 0, width: 100, height: 100 }, [{ x: 50, y: 50, width: 100, height: 100 }]);
  assert.equal(r.action, 'move');
});
test('无视频不能进', () => {
  assert.equal(canEnter({}).reason, 'no_video');
});
test('未播放不能进', () => {
  assert.equal(canEnter({ hasVideo: true, playing: false }).reason, 'not_playing');
});
test('有版权保护不能进', () => {
  assert.equal(canEnter({ hasVideo: true, playing: true, drm: true }).reason, 'drm_protected');
});
test('条件满足可以进', () => {
  assert.equal(canEnter({ hasVideo: true, playing: true }).ok, true);
});
test('太小的放大到最小宽', () => {
  assert.equal(clampSize({ width: 100, height: 60 }, { area }).width, 240);
});
test('太大的缩到上限', () => {
  assert.ok(clampSize({ width: 900, height: 500 }, { area }).width <= 400);
});
test('保持宽高比', () => {
  const r = clampSize({ width: 320, height: 180 }, { area });
  assert.ok(Math.abs(r.width / r.height - 16 / 9) < 0.1);
});
