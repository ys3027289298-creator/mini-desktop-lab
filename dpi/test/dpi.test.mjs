
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPhysical, toLogical, alignLine, pickScale, safeSize, physicalDpi, calibrationError, calibrate, displayKey, resolveCalibration } from '../src/dpi.mjs';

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

test('无校准时物理 DPI 退回到逻辑 DPI', () => {
  assert.equal(physicalDpi(96, null), 96);
});
test('画大的尺把物理 DPI 往下修', () => {
  // 标称 10mm 实际 12mm：真实密度只有逻辑值的 10/12
  assert.ok(Math.abs(physicalDpi(96, { measuredMm: 10, physicalMm: 12 }) - 80) < 1e-9);
});
test('非法逻辑 DPI 返回零', () => {
  assert.equal(physicalDpi(0, { measuredMm: 10, physicalMm: 12 }), 0);
});
test('校准记录缺实物长度时不修正', () => {
  assert.equal(physicalDpi(96, { measuredMm: 10, physicalMm: 0 }), 96);
});
test('误差为量到减实物再除以实物', () => {
  assert.ok(Math.abs(calibrationError(12, 10) - 0.2) < 1e-9);
});
test('画大时误差为负：量到 10 实物 12', () => {
  assert.ok(Math.abs(calibrationError(10, 12) - (-1 / 6)) < 1e-9);
});
test('实物长度为零误差无法定义', () => {
  assert.equal(calibrationError(10, 0), null);
});
test('拖动校准生成带键的记录', () => {
  const c = calibrate(10, 12, { model: 'U2719D', resolution: { width: 2560, height: 1440 } });
  assert.deepEqual(c, { measuredMm: 10, physicalMm: 12, key: 'U2719D|2560x1440' });
});
test('缺型号或分辨率的校准无效', () => {
  assert.equal(calibrate(10, 12, { model: '', resolution: { width: 1, height: 1 } }), null);
});
test('型号加分辨率组成存储键', () => {
  assert.equal(displayKey('U2719D', { width: 2560, height: 1440 }), 'U2719D|2560x1440');
});
test('同型号不同分辨率是两份校准', () => {
  assert.notEqual(
    displayKey('U2719D', { width: 2560, height: 1440 }),
    displayKey('U2719D', { width: 1920, height: 1080 }),
  );
});
test('用户校准优先于下发默认值', () => {
  const key = 'U2719D|2560x1440';
  const r = resolveCalibration(
    key,
    { [key]: { measuredMm: 10, physicalMm: 11 } },
    { [key]: { measuredMm: 10, physicalMm: 12 } },
  );
  assert.equal(r.physicalMm, 11);
});
test('无用户校准用随版本下发的默认值', () => {
  const key = 'U2719D|2560x1440';
  const r = resolveCalibration(key, {}, { [key]: { measuredMm: 10, physicalMm: 12 } });
  assert.equal(r.physicalMm, 12);
});
test('两边都没有校准时返回 null', () => {
  assert.equal(resolveCalibration('x', {}, {}), null);
});
