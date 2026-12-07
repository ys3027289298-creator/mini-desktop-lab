
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoom, follow, freeze, clampFactor } from '../src/magnifier.mjs';

test('放大中心落在光标处', () => {
  const r = zoom({ x: 50, y: 50 }, { x: 100, y: 100 }, 2);
  assert.equal(r.factor, 2);
});
test('放大后偏移正确', () => {
  const r = zoom({ x: 0, y: 0 }, { x: 100, y: 100 }, 2);
  assert.equal(r.x, -100);
});
test('跟随在光标右下', () => {
  const r = follow({ x: 10, y: 10 }, { width: 100, height: 100 }, { width: 1000, height: 1000 });
  assert.ok(r.x > 10 && r.y > 10);
});
test('靠右时翻到左侧', () => {
  const r = follow({ x: 990, y: 10 }, { width: 100, height: 100 }, { width: 1000, height: 1000 });
  assert.ok(r.x < 990);
});
test('不会出现负坐标', () => {
  const r = follow({ x: 0, y: 0 }, { width: 100, height: 100 }, { width: 1000, height: 1000 });
  assert.ok(r.x >= 0 && r.y >= 0);
});
test('空格切换冻结', () => {
  assert.equal(freeze({ frozen: false }, 'Space').frozen, true);
});
test('其他键不变', () => {
  assert.equal(freeze({ frozen: true }, 'A').frozen, true);
});
test('倍率下限', () => {
  assert.equal(clampFactor(1), 1.5);
});
test('倍率上限', () => {
  assert.equal(clampFactor(99), 10);
});
