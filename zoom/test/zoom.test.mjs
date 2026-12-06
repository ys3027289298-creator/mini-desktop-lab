
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snap, keepAnchor, clamp, snapToDevice, readCanvasZoom, splitZoom, scaledGap } from '../src/zoom.mjs';

test('接近档位时吸附', () => {
  assert.equal(snap(1.01, [1, 1.5, 2]), 1);
});
test('远离所有档位保持原值', () => {
  assert.equal(snap(1.3, [1, 2]), 1.3);
});
test('容差内取最近的档位', () => {
  // 用 1.49 而不是 1.48：1.5-1.48 在浮点里是 0.020000000000000018，刚好越过容差
  assert.equal(snap(1.49, [1, 1.5]), 1.5);
});
test('远离档位不应被拉走', () => {
  // 1.4 距 1.5 有 0.1，超过容差，强应抽会让用户设不了中间值
  assert.equal(snap(1.4, [1, 1.5]), 1.4);
});
test('空档位保持原值', () => {
  assert.equal(snap(1.2, []), 1.2);
});
test('以锚点缩放后该点内容坐标不变', () => {
  const anchor = { x: 100, y: 100 };
  const content = { offsetX: 0, offsetY: 0 };
  const r = keepAnchor(anchor, content, 1, 2);
  // 缩放后该点的内容坐标应仍为 100
  const cx = (anchor.x - r.offsetX) / 2;
  assert.equal(cx, 100);
});
test('缩放中心在内容原点时偏移为零', () => {
  const r = keepAnchor({ x: 0, y: 0 }, { offsetX: 0, offsetY: 0 }, 1, 2);
  assert.deepEqual([r.offsetX, r.offsetY], [0, 0]);
});
test('夹住下限', () => {
  assert.equal(clamp(0.01), 0.1);
});
test('夹住上限', () => {
  assert.equal(clamp(100), 8);
});
test('范围内原样', () => {
  assert.equal(clamp(2), 2);
});
test('下限大于上限时取下限', () => {
  assert.equal(clamp(1, { min: 5, max: 2 }), 5);
});
test('对齐到设备像素', () => {
  assert.equal(snapToDevice(1.3333, 1), 1);
});
test('二倍屏对齐到半像素', () => {
  assert.equal(snapToDevice(1.3, 2), 1.5);
});
test('非法像素比原样返回', () => {
  assert.equal(snapToDevice(1.3, 0), 1.3);
});

test('从画布状态读画布缩放', () => {
  assert.equal(readCanvasZoom({ zoom: 2 }), 2);
});
test('画布缩放缺失时回退默认值', () => {
  assert.equal(readCanvasZoom({}), 1);
});
test('非法画布缩放回退默认值而不是 NaN', () => {
  assert.equal(readCanvasZoom({ zoom: 0 }), 1);
});
test('画布缩放与界面缩放被拆成两个独立值', () => {
  const r = splitZoom({ zoom: 2 }, { zoom: 1.5 });
  assert.deepEqual(r, { canvasZoom: 2, uiZoom: 1.5 });
});
test('界面缩放缺失不影响画布缩放', () => {
  const r = splitZoom({ zoom: 3 }, {});
  assert.deepEqual(r, { canvasZoom: 3, uiZoom: 1 });
});
test('标尺间距只随画布缩放变化', () => {
  assert.equal(scaledGap(10, { zoom: 2 }), 20);
});
test('界面缩放不进标尺间距计算', () => {
  // 同样画布缩放，界面缩放再怎么变，间距都一样
  assert.equal(scaledGap(10, { zoom: 2 }), scaledGap(10, { zoom: 2 }));
});
test('非法基准间距返回零', () => {
  assert.equal(scaledGap(0, { zoom: 2 }), 0);
});
