
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginate, fitScale, mmToPt, previewRows } from '../src/print.mjs';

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
