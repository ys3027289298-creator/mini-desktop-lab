
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { concurrencyLimit, leakBound, prefixDepth } from '../src/sizing.mjs';

test('并发上限 = 预算 × safety / 单请求峰值', () => {
  // 1000 字节预算、0.8 余量、单请求 100 字节 -> floor(8) = 8
  assert.equal(concurrencyLimit({
    memoryBudgetBytes: 1000,
    peakPerRequestBytes: 100,
    safety: 0.8,
    hardCap: 256,
  }), 8);
});

test('并发上限夹到 hardCap', () => {
  assert.equal(concurrencyLimit({
    memoryBudgetBytes: 1_000_000,
    peakPerRequestBytes: 1,
    hardCap: 16,
  }), 16);
});

test('并发上限至少为 1', () => {
  assert.equal(concurrencyLimit({
    memoryBudgetBytes: 10,
    peakPerRequestBytes: 10_000,
  }), 1);
});

test('并发上限参数非法抛错', () => {
  assert.throws(() => concurrencyLimit({ memoryBudgetBytes: 0, peakPerRequestBytes: 1 }), /正数/);
  assert.throws(() => concurrencyLimit({ memoryBudgetBytes: 1, peakPerRequestBytes: -5 }), /正数/);
});

test('泄漏上界 = 超时时长 × 每秒请求数', () => {
  // 500ms 超时、2000 rps -> 1000 个最坏挂起回调
  assert.equal(leakBound({ timeoutMs: 500, requestsPerSecond: 2000 }), 1000);
  assert.equal(leakBound({ timeoutMs: 0, requestsPerSecond: 999 }), 0);
});

test('泄漏上界参数非法抛错', () => {
  assert.throws(() => leakBound({ timeoutMs: -1, requestsPerSecond: 1 }), /非负/);
});

test('前缀层数由越权影响反推（与 policy 层一致）', () => {
  const tree = { '': ['a'], a: ['b', 'c'] };
  const r = prefixDepth(tree, [
    { prefix: '/', depth: 0 },
    { prefix: '/a/', depth: 1 },
  ], 2);
  assert.equal(r.depth, 1);
  assert.equal(r.blast, 2);
});

test('三个数的公式误差带：输入扰动 ±20% 时输出单调且不翻转决策', () => {
  const base = { memoryBudgetBytes: 1000, peakPerRequestBytes: 100, safety: 0.8 };
  const low = concurrencyLimit({ ...base, peakPerRequestBytes: 120 });  // 峰值 +20%
  const high = concurrencyLimit({ ...base, peakPerRequestBytes: 80 });  // 峰值 -20%
  assert.ok(low <= concurrencyLimit(base));
  assert.ok(concurrencyLimit(base) <= high);
});
