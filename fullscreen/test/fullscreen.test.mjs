
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mode, canExit, reconcile, viewport } from '../src/fullscreen.mjs';

test('独占模式隐藏光标', () => {
  assert.equal(mode({ exclusive: true }).cursorHidden, true);
});
test('无边框模式不隐藏光标', () => {
  assert.equal(mode({ windowed: true }).cursorHidden, false);
});
test('普通模式', () => {
  assert.equal(mode({}).mode, 'normal');
});
test('非全屏不能退出', () => {
  assert.equal(canExit('normal', 'Escape').reason, 'not_fullscreen');
});
test('全屏按 Esc 可退', () => {
  assert.equal(canExit('borderless', 'Escape').can, true);
});
test('禁用 Esc 时不可退', () => {
  assert.equal(canExit('exclusive', 'Escape', { allowEsc: false }).reason, 'esc_disabled');
});
test('其他键不退出', () => {
  assert.equal(canExit('borderless', 'Enter').reason, 'wrong_key');
});
test('状态一致不变', () => {
  assert.equal(reconcile(true, true).changed, false);
});
test('系统退出要跟随', () => {
  const r = reconcile(true, false);
  assert.equal(r.isFull, false);
  assert.equal(r.changed, true);
});
test('全屏用整个屏幕', () => {
  assert.equal(viewport(true, { width: 1920, height: 1080 }).width, 1920);
});
test('非全屏留边距', () => {
  assert.equal(viewport(false, { width: 1920, height: 1080 }).inset, 20);
});
