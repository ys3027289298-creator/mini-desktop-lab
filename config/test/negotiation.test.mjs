
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  negotiate,
  planRetention,
  effectiveKeepCount,
} from '../src/negotiation.mjs';

// 配置版本与 schema 版本同步递增：cK 只能被 supportedSchema >= K 的客户端理解。
const versions = [
  { configVersion: 'c5', seq: 5, schemaVersion: 5, publishedAt: 5000 },
  { configVersion: 'c4', seq: 4, schemaVersion: 4, publishedAt: 4000 },
  { configVersion: 'c3', seq: 3, schemaVersion: 3, publishedAt: 3000 },
  { configVersion: 'c2', seq: 2, schemaVersion: 2, publishedAt: 2000 },
  { configVersion: 'c1', seq: 1, schemaVersion: 1, publishedAt: 1000 },
];

test('语义化版本比较按数值段而不是字典序', () => {
  assert.equal(compareSemver('1.10.0', '1.9.0'), 1);
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
  assert.equal(compareSemver('1.2', '1.2.0'), 0);
});

test('协商：老客户端只拿到它能理解的最新旧版，绝不拿到新字段配置', () => {
  const result = negotiate({ supportedSchema: 2, clientVersion: '1.0.0' }, versions);
  assert.equal(result.ok, true);
  assert.equal(result.configVersion, 'c2');
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.downgraded, true);
  assert.ok(result.warnings.some((w) => w.includes('instead of newest c5')));
});

test('协商：新客户端拿到最新版且不标记降级', () => {
  const result = negotiate({ supportedSchema: 5, clientVersion: '5.0.0' }, versions);
  assert.equal(result.configVersion, 'c5');
  assert.equal(result.downgraded, false);
  assert.equal(result.clientAhead, false);
});

test('协商：客户端比所有服务端配置都新时返回最新旧版并提示功能降级', () => {
  const result = negotiate({ supportedSchema: 9, clientVersion: '9.0.0' }, versions);
  assert.equal(result.configVersion, 'c5');
  assert.equal(result.clientAhead, true);
  assert.ok(result.warnings.some((w) => w.includes('features degrade gracefully')));
});

test('协商：schema 兼容但 App 版本低于 minClientVersion 时判为不可用', () => {
  const gated = [{ configVersion: 'c9', seq: 9, schemaVersion: 9, minClientVersion: '2.0.0' }];
  const oldClient = negotiate({ supportedSchema: 9, clientVersion: '1.0.0' }, gated);
  assert.equal(oldClient.ok, false);
  assert.equal(oldClient.decision, 'force_upgrade');
  assert.equal(oldClient.forceUpgrade, true);
  assert.equal(oldClient.upgradeClientVersion, '2.0.0');

  const newClient = negotiate({ supportedSchema: 9, clientVersion: '2.1.0' }, gated);
  assert.equal(newClient.ok, true);
  assert.equal(newClient.configVersion, 'c9');
});

test('协商：撤回版本不参与选择', () => {
  const list = versions.map((v) => (v.configVersion === 'c5' ? { ...v, withdrawn: true } : v));
  const result = negotiate({ supportedSchema: 5 }, list);
  assert.equal(result.configVersion, 'c4');
});

test('协商：env/appId 作用域不一致的版本不下发', () => {
  const prodOnly = versions.map((v) => ({ ...v, env: 'production', appId: 'mini-desktop' }));
  const wrongEnv = negotiate({ supportedSchema: 5, env: 'test', appId: 'mini-desktop' }, prodOnly);
  assert.equal(wrongEnv.ok, false);
  assert.equal(wrongEnv.forceUpgrade, true);
  const sameEnv = negotiate({ supportedSchema: 5, env: 'production', appId: 'mini-desktop' }, prodOnly);
  assert.equal(sameEnv.configVersion, 'c5');
});

test('留存规划：保留最新 2 个版本覆盖 95% 用户，最老队列强制升级', () => {
  const distribution = [
    { clientVersion: '5.0.0', supportedSchema: 5, users: 800 },
    { clientVersion: '4.0.0', supportedSchema: 4, users: 150 },
    { clientVersion: '1.0.0', supportedSchema: 1, users: 50 },
  ];
  const plan = planRetention(distribution, versions, { targetCoverage: 0.9 });
  assert.equal(plan.keepCount, 2);
  assert.deepEqual(plan.keep.map((v) => v.configVersion), ['c5', 'c4']);
  assert.deepEqual(plan.prune.map((v) => v.configVersion), ['c3', 'c2', 'c1']);
  assert.ok(Math.abs(plan.coverage - 0.95) < 1e-12);
  assert.equal(plan.coveredUsers, 950);
  assert.equal(plan.uncovered.length, 1);
  assert.equal(plan.uncovered[0].supportedSchema, 1);
  assert.equal(plan.uncoveredUsers, 50);
  assert.ok(Math.abs(plan.uncoveredFraction - 0.05) < 1e-12);
  assert.equal(plan.policy, 'target_coverage_met_rest_force_upgrade');
});

test('留存规划：恰好九成时 K=1，剩余一成强制升级', () => {
  const distribution = [
    { clientVersion: '5.0.0', supportedSchema: 5, users: 900 },
    { clientVersion: '1.0.0', supportedSchema: 1, users: 100 },
  ];
  const plan = planRetention(distribution, versions, { targetCoverage: 0.9 });
  assert.equal(plan.keepCount, 1);
  assert.deepEqual(plan.keep.map((v) => v.configVersion), ['c5']);
  assert.ok(Math.abs(plan.coverage - 0.9) < 1e-12);
  assert.ok(Math.abs(plan.uncoveredFraction - 0.1) < 1e-12);
  assert.equal(plan.uncovered[0].clientVersion, '1.0.0');
});

test('留存规划：全员在最新版本时只保留 1 个且全覆盖', () => {
  const plan = planRetention([{ clientVersion: '5.0.0', supportedSchema: 5, users: 1000 }], versions);
  assert.equal(plan.keepCount, 1);
  assert.equal(plan.coverage, 1);
  assert.equal(plan.policy, 'all_covered');
  assert.deepEqual(plan.uncovered, []);
});

test('留存规划：全是最老客户端时必须保留全部版本才能覆盖', () => {
  const plan = planRetention([{ clientVersion: '1.0.0', supportedSchema: 1, users: 100 }], versions);
  assert.equal(plan.keepCount, 5);
  assert.equal(plan.coverage, 1);
  assert.deepEqual(plan.prune, []);
});

test('留存规划：没有版本时所有队列强制升级', () => {
  const plan = planRetention([{ supportedSchema: 3, users: 10 }], []);
  assert.equal(plan.keepCount, 0);
  assert.equal(plan.uncovered.length, 1);
  assert.equal(plan.uncovered[0].forceUpgrade, true);
});

test('留存与协商都是确定性的：同样输入重放结果一致', () => {
  const distribution = [
    { clientVersion: '5.0.0', supportedSchema: 5, users: 800 },
    { clientVersion: '2.0.0', supportedSchema: 2, users: 200 },
  ];
  assert.deepEqual(planRetention(distribution, versions), planRetention(structuredClone(distribution), structuredClone(versions)));
  assert.deepEqual(
    negotiate({ supportedSchema: 3, clientVersion: '3.0.0' }, versions),
    negotiate({ supportedSchema: 3, clientVersion: '3.0.0' }, structuredClone(versions)),
  );
});

test('生效保留个数取分布覆盖需求与回滚窗口需求的大值', () => {
  const plan = planRetention([{ supportedSchema: 5, users: 1 }], versions);
  assert.equal(effectiveKeepCount(plan, { rollbackKeepCount: 3 }), 3);
  assert.equal(effectiveKeepCount(plan, { rollbackKeepCount: 0 }), 1);
});
