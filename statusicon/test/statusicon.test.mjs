
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state, badge, menu, throttle } from '../src/statusicon.mjs';

test('错误优先', () => {
  assert.equal(state(['idle', 'error', 'busy']), 'error');
});
test('无错误时警告优先', () => {
  assert.equal(state(['idle', 'warn']), 'warn');
});
test('空列表为空闲', () => {
  assert.equal(state([]), 'idle');
});
test('零不显示角标', () => {
  assert.equal(badge(0), null);
});
test('正常数量直接显示', () => {
  assert.equal(badge(5), '5');
});
test('超上限显示加号', () => {
  assert.equal(badge(150), '99+');
});
test('错误态有重试', () => {
  assert.ok(menu('error').some((m) => m.id === 'retry'));
});
test('正常态无重试', () => {
  assert.ok(!menu('idle').some((m) => m.id === 'retry'));
});
test('窗口内不刷新', () => {
  assert.equal(throttle(100, 0).update, false);
});
test('窗口外刷新', () => {
  assert.equal(throttle(300, 0).update, true);
});
