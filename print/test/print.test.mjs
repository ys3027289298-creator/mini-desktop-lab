
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginate, fitScale, mmToPt, previewRows, printDpi, mmToPrintPx, printPxToMm, screenAndPrintPixels } from '../src/print.mjs';

test('分页覆盖全部行', () => {
  const p = paginate(25, 10, { header: 0 });
  assert.equal(p.length, 3);
  assert.equal(p[2].to, 25);
});
test('表头占一行', () => {
  const p = paginate(25, 10, { header: 1 });
  assert.equal(p.length, 3);
});
test('空数据返回空', () => {
  assert.deepEqual(paginate(0, 10), []);
});
test('非法每页行数返回空', () => {
  assert.deepEqual(paginate(10, 0), []);
});

test('内容窄不缩放', () => {
  assert.equal(fitScale(100, 200), 1);
});
test('内容宽按比例缩', () => {
  assert.equal(fitScale(200, 100), 0.5);
});
test('缩放下限生效', () => {
  assert.equal(fitScale(1000, 100, { min: 0.5 }), 0.5);
});
test('非法参数返回 -1', () => {
  assert.equal(fitScale(0, 100), -1);
});

test('毫米转点', () => {
  assert.equal(mmToPt(10), 28.35);
});
test('零毫米为 0', () => {
  assert.equal(mmToPt(0), 0);
});

test('预览只取前几页', () => {
  const rows = Array.from({ length: 25 }, (_, i) => i);
  const p = paginate(25, 10, { header: 0 });
  assert.equal(previewRows(p, rows, 2).length, 2);
});
test('预览内容正确', () => {
  const rows = [0, 1, 2, 3];
  const p = paginate(4, 2, { header: 0 });
  assert.deepEqual(previewRows(p, rows, 1), [[0, 1]]);
});

test('打印密度由打印机分辨率乘缩放', () => {
  assert.equal(printDpi(600, 1), 600);
});
test('50% 缩放时打印密度减半', () => {
  assert.equal(printDpi(600, 0.5), 300);
});
test('打印参数非法时密度为零', () => {
  assert.equal(printDpi(0, 1), 0);
  assert.equal(printDpi(600, 0), 0);
});

test('10 毫米在 600DPI 100% 缩放下的打印像素', () => {
  assert.ok(Math.abs(mmToPrintPx(10, 600, 1) - 6000 / 25.4) < 1e-9);
});
test('100% 缩放打印 25.4 毫米恰为一英寸对应的像素', () => {
  assert.ok(Math.abs(mmToPrintPx(25.4, 300, 1) - 300) < 1e-9);
});
test('打印缩放 1.2 倍时像素同比放大', () => {
  assert.ok(Math.abs(mmToPrintPx(25.4, 300, 1.2) - 360) < 1e-9);
});
test('零长度返回零像素', () => {
  assert.equal(mmToPrintPx(0, 600, 1), 0);
});

test('像素反算毫米与正算互逆', () => {
  const px = mmToPrintPx(17, 600, 0.8);
  assert.ok(Math.abs(printPxToMm(px, 600, 0.8) - 17) < 1e-9);
});
test('非法像素反算返回零', () => {
  assert.equal(printPxToMm(0, 600, 1), 0);
});

test('同一长度屏幕与打印像素数相互独立', () => {
  const r = screenAndPrintPixels(25.4, 80, 600, 1);
  assert.ok(Math.abs(r.screen - 80) < 1e-9);
  assert.ok(Math.abs(r.printed - 600) < 1e-9);
});
test('打印缩放不改变屏幕一侧的像素数', () => {
  const a = screenAndPrintPixels(25.4, 80, 600, 1);
  const b = screenAndPrintPixels(25.4, 80, 600, 0.5);
  assert.equal(a.screen, b.screen);
  assert.notEqual(a.printed, b.printed);
});
