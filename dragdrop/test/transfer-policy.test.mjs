import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferMs, thresholdBytes, chooseTransfer, TRANSFER_DEFAULTS } from '../src/transfer-policy.mjs';

test('转交耗时 = 固定开销 + 大小/带宽', () => {
  assert.equal(transferMs(0, { fixedCostMs: 0.3, bandwidthBytesPerMs: 500000 }), 0.3);
  assert.equal(transferMs(500000, { fixedCostMs: 0.3, bandwidthBytesPerMs: 500000 }), 1.3);
});

test('阈值 S* = C·B', () => {
  assert.equal(thresholdBytes({ fixedCostMs: 0.3, bandwidthBytesPerMs: 500000 }), 150000);
});

test('默认参数下阈值约百 KB 量级', () => {
  const s = thresholdBytes();
  assert.ok(s >= 50_000 && s <= 500_000, `阈值落在工程区间，实际 ${s}`);
});

test('小于等于阈值传内容，大于阈值传句柄', () => {
  const opts = { fixedCostMs: 0.3, bandwidthBytesPerMs: 500000, handleBytes: 512 };
  const sStar = thresholdBytes(opts);
  assert.equal(chooseTransfer(sStar, opts).mode, 'content'); // 边界归内容侧
  assert.equal(chooseTransfer(sStar + 1, opts).mode, 'handle');
  assert.equal(chooseTransfer(1024, opts).mode, 'content');
  assert.equal(chooseTransfer(1024 ** 3, opts).mode, 'handle');
});

test('句柄耗时与文件大小无关，内容耗时线性增长', () => {
  const opts = { fixedCostMs: 0.3, bandwidthBytesPerMs: 500000, handleBytes: 512 };
  const small = chooseTransfer(1024, opts);
  const huge = chooseTransfer(1024 ** 3, opts);
  assert.ok(Math.abs(small.handleMs - huge.handleMs) < 1e-9);
  assert.ok(huge.contentMs > small.contentMs * 100);
});

test('非法参数返回 NaN / invalid，不产出误导结论', () => {
  assert.ok(Number.isNaN(transferMs(10, { fixedCostMs: 0.3, bandwidthBytesPerMs: 0 })));
  assert.equal(chooseTransfer(10, { fixedCostMs: 0.3, bandwidthBytesPerMs: -1 }).mode, 'invalid');
});

test('默认参数存在且为正数', () => {
  assert.ok(TRANSFER_DEFAULTS.fixedCostMs > 0);
  assert.ok(TRANSFER_DEFAULTS.bandwidthBytesPerMs > 0);
});
