
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { group, layout, thumb, jumpList } from '../src/taskbar.mjs';

test('同应用窗口归一组', () => {
  const r = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  assert.equal(r[0].count, 2);
});
test('不同应用分开', () => {
  const r = group([{ app: 'a' }, { app: 'b' }], (w) => w.app);
  assert.equal(r.length, 2);
});
test('合并时每组一个图标', () => {
  const g = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  assert.equal(layout(g, { combine: true })[0].display, 1);
});
test('不合并时每个窗口一个图标', () => {
  const g = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  assert.equal(layout(g, { combine: false }).length, 2);
});
test('缩略图保持比例', () => {
  const r = thumb({ width: 800, height: 600 }, { width: 160, height: 160 });
  assert.equal(r.width / r.height, 800 / 600);
});
test('缩略图不超出盒子', () => {
  const r = thumb({ width: 800, height: 600 }, { width: 160, height: 160 });
  assert.ok(r.width <= 160 && r.height <= 160);
});
test('跳转列表受限', () => {
  assert.equal(jumpList(new Array(20), { max: 5 }).length, 5);
});
test('文件不足全列出', () => {
  assert.equal(jumpList([1, 2]).length, 2);
});
