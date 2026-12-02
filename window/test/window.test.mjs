
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampToScreen, restoreBounds, createWindowManager } from '../src/window.mjs';

test('窗口完全在内不变', () => {
  assert.deepEqual(clampToScreen({ x: 10, y: 10, w: 100, h: 100 }, { w: 800, h: 600 }),
    { x: 10, y: 10, w: 100, h: 100 });
});
test('超出右边界被推回', () => {
  assert.equal(clampToScreen({ x: 780, y: 0, w: 100, h: 100 }, { w: 800, h: 600 }).x, 700);
});
test('负坐标归零', () => {
  assert.equal(clampToScreen({ x: -50, y: -50, w: 100, h: 100 }, { w: 800, h: 600 }).x, 0);
});
test('窗口比屏大时缩到屏宽', () => {
  const r = clampToScreen({ x: 0, y: 0, w: 1000, h: 100 }, { w: 800, h: 600 });
  assert.equal(r.w, 800);
});
test('恢复时屏幕还在就用原位置', () => {
  const saved = { x: 100, y: 100, w: 400, h: 300 };
  assert.deepEqual(restoreBounds(saved, [{ x: 0, y: 0, w: 1920, h: 1080 }]), saved);
});
test('屏幕没了回到主屏可见区', () => {
  const saved = { x: 3000, y: 100, w: 400, h: 300 };
  const r = restoreBounds(saved, [{ x: 0, y: 0, w: 1920, h: 1080 }]);
  assert.ok(r.x + r.w <= 1920);
});
test('坐标落入不存在的区域时回退主屏居中', () => {
  const saved = { x: 3000, y: 100, w: 400, h: 300 };
  const r = restoreBounds(saved, [{ x: 0, y: 0, w: 1920, h: 1080 }]);
  assert.deepEqual(r, { x: 760, y: 390, w: 400, h: 300 });
});
test('主屏带全局偏移时按偏移居中', () => {
  const saved = { x: -5000, y: 0, w: 200, h: 200 };
  const screens = [{ x: 1920, y: 0, w: 1920, h: 1080, primary: true }];
  assert.deepEqual(restoreBounds(saved, screens), { x: 2780, y: 440, w: 200, h: 200 });
});
test('多屏下落在副屏的位置照常恢复', () => {
  const saved = { x: 2000, y: 100, w: 400, h: 300 };
  const screens = [{ x: 0, y: 0, w: 1920, h: 1080 }, { x: 1920, y: 0, w: 1920, h: 1080 }];
  assert.deepEqual(restoreBounds(saved, screens), saved);
});
test('越界部分夹取时尊重屏幕全局偏移', () => {
  const screen = { x: 1920, y: 0, w: 1920, h: 1080 };
  const r = clampToScreen({ x: 3700, y: 0, w: 400, h: 300 }, screen);
  assert.equal(r.x, 3440);
});
test('无屏幕返回 null', () => {
  assert.equal(restoreBounds({ x: 0, y: 0, w: 1, h: 1 }, []), null);
});
test('同 key 第二次不新建', () => {
  const m = createWindowManager();
  const a = m.open('main', () => ({ id: 1 }));
  const b = m.open('main', () => ({ id: 2 }));
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.win, b.win);
});
test('关闭后可重开', () => {
  const m = createWindowManager();
  m.open('a', () => ({}));
  m.close('a');
  assert.equal(m.open('a', () => ({})).created, true);
});
