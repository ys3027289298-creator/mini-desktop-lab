
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDIP, toPhysical, screenOf, unionRect, transferScale, taskbarWindows, screenId } from '../src/screens.mjs';

test('物理转 DIP', () => {
  assert.equal(toDIP(200, 2), 100);
});
test('DIP 转物理', () => {
  assert.equal(toPhysical(100, 2), 200);
});
test('缩放非法返回 -1', () => {
  assert.equal(toDIP(100, 0), -1);
});
test('窗口归属中心所在屏', () => {
  const screens = [{ x: 0, y: 0, w: 1920, h: 1080 }, { x: 1920, y: 0, w: 1920, h: 1080 }];
  assert.equal(screenOf({ x: 2000, y: 100, w: 400, h: 300 }, screens).x, 1920);
});
test('窗口中心在空隙返回 null', () => {
  const screens = [{ x: 0, y: 0, w: 100, h: 100 }, { x: 500, y: 0, w: 100, h: 100 }];
  assert.equal(screenOf({ x: 250, y: 0, w: 100, h: 100 }, screens), null);
});
test('无屏幕返回 null', () => {
  assert.equal(screenOf({ x: 0, y: 0, w: 1, h: 1 }, []), null);
});
test('并集覆盖所有屏', () => {
  const r = unionRect([{ x: 0, y: 0, w: 100, h: 100 }, { x: 200, y: 50, w: 100, h: 100 }]);
  assert.deepEqual(r, { x: 0, y: 0, w: 300, h: 150 });
});
test('跨屏缩放保持视觉尺寸', () => {
  const w = transferScale({ x: 0, y: 0, w: 400, h: 300 }, 1, 2);
  assert.equal(w.w, 800);
});
test('缩回小屏', () => {
  const w = transferScale({ x: 0, y: 0, w: 400, h: 300 }, 2, 1);
  assert.equal(w.w, 200);
});
test('非法缩放返回 null', () => {
  assert.equal(transferScale({ w: 1, h: 1 }, 0, 2), null);
});

test('每屏的栏只显示本屏窗口', () => {
  const screens = [{ x: 0, y: 0, w: 1920, h: 1080 }, { x: 1920, y: 0, w: 1920, h: 1080 }];
  const wins = [{ id: 'p', x: 100, y: 100, w: 400, h: 300 }, { id: 's', x: 2100, y: 100, w: 400, h: 300 }];
  const bars = taskbarWindows(wins, screens);
  assert.deepEqual(bars[0].windows.map((w) => w.id), ['p']);
  assert.deepEqual(bars[1].windows.map((w) => w.id), ['s']);
});
test('默认不把所有窗口塞进主屏', () => {
  const screens = [{ x: 0, y: 0, w: 1920, h: 1080 }, { x: 1920, y: 0, w: 1920, h: 1080 }];
  const wins = [{ id: 'a', x: 100, y: 100, w: 400, h: 300 }, { id: 'b', x: 2100, y: 100, w: 400, h: 300 }];
  assert.ok(!taskbarWindows(wins, screens)[0].windows.some((w) => w.id === 'b'));
});
test('旧行为可显式恢复：全在主屏栏', () => {
  const screens = [{ x: 0, y: 0, w: 1920, h: 1080 }, { x: 1920, y: 0, w: 1920, h: 1080 }];
  const wins = [{ id: 'a', x: 100, y: 100, w: 400, h: 300 }, { id: 'b', x: 2100, y: 100, w: 400, h: 300 }];
  const bars = taskbarWindows(wins, screens, { perMonitor: false });
  assert.deepEqual(bars[0].windows.map((w) => w.id).sort(), ['a', 'b']);
  assert.equal(bars[1].windows.length, 0);
});
test('空隙里的窗口归主屏，不丢', () => {
  const screens = [{ x: 0, y: 0, w: 100, h: 100 }, { x: 500, y: 0, w: 100, h: 100 }];
  const wins = [{ id: 'g', x: 250, y: 0, w: 100, h: 100 }];
  const bars = taskbarWindows(wins, screens);
  assert.deepEqual(bars[0].windows.map((w) => w.id), ['g']);
});
test('无屏幕返回空', () => {
  assert.deepEqual(taskbarWindows([{ id: 'a', x: 0, y: 0, w: 1, h: 1 }], []), []);
});
test('栏有稳定标识', () => {
  const s = { x: 0, y: 0, w: 100, h: 100 };
  assert.equal(screenId(s), '0:0,0');
});
