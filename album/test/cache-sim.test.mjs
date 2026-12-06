
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCacheWorkload,
  simulateCache,
  cacheTradeoffReport,
} from '../src/cache-sim.mjs';

test('workload 确定性：同种子两次生成完全相同的事件序列', () => {
  const a = buildCacheWorkload();
  const b = buildCacheWorkload();
  assert.equal(a.length, b.length);
  assert.deepEqual(a, b);
  const c = buildCacheWorkload({ seed: 1 });
  // seq 10 仍在每账号顺序浏览前缀里（不用随机数），取随机回看段的事件比对种子差异。
  assert.notDeepEqual(a[100], c[100]);
});

test('workload 覆盖多账号、每账号先顺序后回看', () => {
  const events = buildCacheWorkload({ accounts: 3, imagesPerAccount: 4, viewsPerAccount: 20 });
  assert.equal(events.length, 60);
  assert.deepEqual([...new Set(events.map((e) => e.userId))], ['u_1000', 'u_1001', 'u_1002']);
  // 每个账号前 4 个事件依次是 img_01..img_04。
  const firstAccount = events.slice(0, 4).map((e) => e.cacheKey);
  assert.deepEqual(firstAccount, ['img_01', 'img_02', 'img_03', 'img_04']);
});

test('共用缓存复现事故：后账号命中前账号留下的键（跨账号泄漏）', () => {
  const events = buildCacheWorkload({ accounts: 2, imagesPerAccount: 3, viewsPerAccount: 10, seed: 7 });
  const shared = simulateCache(events, { mode: 'shared' });
  assert.ok(shared.crossAccountHits > 0);
  assert.ok(shared.leaked.length === shared.crossAccountHits);
  // 泄漏记录里缓存属主是 u_1000，访问者是 u_1001。
  assert.ok(shared.leaked.every((l) => l.cachedBy === 'u_1000' && l.accessedBy === 'u_1001'));
  assert.ok(shared.leaked.some((l) => l.cacheKey === 'img_01'));
});

test('隔离缓存：跨账号命中为 0，每个账号独立命名空间', () => {
  const events = buildCacheWorkload({ accounts: 4, imagesPerAccount: 5, viewsPerAccount: 40, seed: 9 });
  const isolated = simulateCache(events, { mode: 'isolated' });
  assert.equal(isolated.crossAccountHits, 0);
  assert.deepEqual(isolated.leaked, []);
  assert.equal(isolated.namespaces, 4);
  // 每个账号首轮冷启动 miss imagesPerAccount 次，其余全部命中（无容量上限）。
  assert.equal(isolated.misses, 4 * 5);
  assert.equal(isolated.hits, events.length - 4 * 5);
});

test('对照报告：隔离命中对合法 oracle 误差为 0，且满足两成阈值', () => {
  const report = cacheTradeoffReport();
  assert.equal(report.isolatedHitErrorRelative, 0);
  assert.equal(report.isolated.crossAccountHits, 0);
  assert.ok(report.withinTolerance);
  // 共用缓存的跨账号泄漏数量就是事故规模的量化。
  assert.ok(report.shared.crossAccountHits > report.events * 0.5);
});

test('LRU 容量受限时隔离缓存可能低于 oracle，但误差仍可被度量', () => {
  const events = buildCacheWorkload({ accounts: 2, imagesPerAccount: 12, viewsPerAccount: 240, seed: 3 });
  const tight = simulateCache(events, { mode: 'isolated', capacity: 4 });
  assert.ok(tight.hits < events.length - 2 * 12); // 容量太小，大量淘汰
  assert.equal(tight.crossAccountHits, 0); // 隔离不变量与容量无关
});

test('未知模式抛错', () => {
  assert.throws(() => simulateCache([], { mode: 'weird' }), /unknown cache mode/);
});
