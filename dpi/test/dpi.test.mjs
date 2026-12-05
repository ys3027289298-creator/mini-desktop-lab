
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPhysical, toLogical, alignLine, pickScale, safeSize } from '../src/dpi.mjs';

test('逻辑转物理', () => {
  assert.equal(toPhysical(100, 2), 200);
});
test('物理转逻辑', () => {
  assert.equal(toLogical(200, 2), 100);
});
test('非法比例原样返回', () => {
  assert.equal(toPhysical(100, 0), 100);
});
test('取整到整数像素', () => {
  assert.equal(toPhysical(10.4, 2), 21);
});
test('线宽至少一个物理像素', () => {
  assert.equal(toPhysical(alignLine(0.5, 2), 2), 1);
});
test('一倍屏线宽不变', () => {
  assert.equal(alignLine(1, 1), 1);
});
test('按窗口中心所在屏取比例', () => {
  const screens = [{ x: 0, y: 0, width: 1000, height: 800, scale: 1 }, { x: 1000, y: 0, width: 1000, height: 800, scale: 2 }];
  assert.equal(pickScale({ x: 1100, y: 100, width: 200, height: 200 }, screens), 2);
});
test('左侧屏用一倍', () => {
  const screens = [{ x: 0, y: 0, width: 1000, height: 800, scale: 1 }, { x: 1000, y: 0, width: 1000, height: 800, scale: 2 }];
  assert.equal(pickScale({ x: 100, y: 100, width: 200, height: 200 }, screens), 1);
});
test('无匹配屏用第一个', () => {
  assert.equal(pickScale({ x: -500, y: -500, width: 10, height: 10 }, [{ scale: 1.5 }]), 1.5);
});
test('尺寸不为零', () => {
  assert.equal(safeSize(0.1, 1).value, 1);
});
test('被夹住时标记', () => {
  assert.equal(safeSize(0.1, 1).clamped, true);
});
test('正常尺寸不夹', () => {
  assert.equal(safeSize(100, 2).clamped, false);
});
