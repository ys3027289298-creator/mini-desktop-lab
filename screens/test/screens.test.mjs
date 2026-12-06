
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toDIP, toPhysical, screenOf, unionRect, transferScale,
  overlapArea, screenByArea, largestOverlapScreen, dominantScreen,
} from '../src/screens.mjs';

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

// ---------- 按窗口所占面积最大的屏归属（看板列数选择依据） ----------

test('重叠面积按交集矩形计算', () => {
  const s = { x: 0, y: 0, w: 1920, h: 1080 };
  assert.equal(overlapArea({ x: 1500, y: 100, w: 800, h: 600 }, s), 420 * 600);
  assert.equal(overlapArea({ x: -500, y: 0, w: 200, h: 100 }, s), 0); // 不重叠
});

test('窗口跨两屏时选重叠面积最大的那块', () => {
  const screens = [
    { x: 0, y: 0, w: 1920, h: 1080 },
    { x: 1920, y: 0, w: 1920, h: 1080 },
  ];
  // 1500..2300：左屏交集 420 宽，右屏 380 宽 -> 左屏
  assert.equal(screenByArea({ x: 1500, y: 100, w: 800, h: 600 }, screens).x, 0);
  // 1800..2600：左屏 120，右屏 680 -> 右屏
  assert.equal(screenByArea({ x: 1800, y: 100, w: 800, h: 600 }, screens).x, 1920);
  assert.equal(largestOverlapScreen, screenByArea);
  assert.equal(dominantScreen, screenByArea);
});

test('面积并列取第一块屏，结果确定', () => {
  const screens = [
    { id: 'a', x: 0, y: 0, w: 100, h: 100 },
    { id: 'b', x: 100, y: 0, w: 100, h: 100 },
  ];
  assert.equal(screenByArea({ x: 50, y: 0, w: 100, h: 100 }, screens).id, 'a');
});

test('完全不重叠时退回中心归属，无屏幕返回 null', () => {
  const screens = [{ x: 0, y: 0, w: 100, h: 100 }, { x: 500, y: 0, w: 100, h: 100 }];
  // 中心 (250,50) 在空隙里，screenOf 返回 null -> screenByArea 也返回第一块兜底
  assert.equal(screenByArea({ x: 250, y: 0, w: 100, h: 100 }, screens).x, 0);
  assert.equal(screenByArea({ x: 0, y: 0, w: 1, h: 1 }, []), null);
  assert.equal(screenByArea(null, screens), null);
});

test('面积规则与中心规则可能给出不同屏，看板以面积规则为准', () => {
  // 两块并排但尺寸/垂直对齐不同的屏：A 矮（y 0..50），B 高且下移（y 10..170）。
  const screens = [
    { id: 'A-short', x: 0, y: 0, w: 100, h: 50 },
    { id: 'B-tall', x: 100, y: 10, w: 100, h: 160 },
  ];
  // 窗口 {55,0,80,80}：中心 (95,40) 落在 A 内（中心规则归 A）；
  // 但与 A 重叠 45×50=2250，与 B 重叠 35×70=2450（面积规则归 B）。
  const win = { x: 55, y: 0, w: 80, h: 80 };
  assert.equal(screenOf(win, screens).id, 'A-short');
  assert.equal(overlapArea(win, screens[0]), 2250);
  assert.equal(overlapArea(win, screens[1]), 2450);
  assert.equal(screenByArea(win, screens).id, 'B-tall');
});
