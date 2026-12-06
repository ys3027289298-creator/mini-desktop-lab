// 事故全链路重演：把题面里的事件链写成可执行场景，
// 逐条验证修复后的行为。三个盯住的指标——默认值指向、环境隔离、版本协商——
// 在这里端到端地断言；最后断言同一次启动重放两次环境判定一致。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig, createMemoryCacheStore, loadStartupConfig } from '../src/config.mjs';
import { negotiate, planRetention } from '../src/negotiation.mjs';
import { createConfigHistory, retentionDaysFromDiscovery } from '../src/history.mjs';

// 事故中的代码默认值：开发时填写，指向测试环境，且没有环境标记护栏。
const incidentDevDefaults = {
  appId: 'mini-desktop',
  env: 'test',
  configVersion: 'dev-default-2026',
  schemaVersion: 1,
  endpoints: {
    configCenter: 'https://config-center-test.internal/v1',
    database: 'test-db.internal:5432',
  },
};

const prodBaked = {
  appId: 'mini-desktop',
  env: 'production',
  configVersion: 'baked-prod-fixed-1',
  schemaVersion: 3,
  endpoints: {
    configCenter: 'https://config-center.example.com/v1',
    api: 'https://api.example.com',
    database: 'db-prod.example.com:5432',
  },
};

const serverVersions = [
  { configVersion: 'cfg-5', seq: 5, schemaVersion: 5, publishedAt: 5000 },
  { configVersion: 'cfg-4', seq: 4, schemaVersion: 4, publishedAt: 4000 },
  { configVersion: 'cfg-3', seq: 3, schemaVersion: 3, publishedAt: 3000 },
  { configVersion: 'cfg-2', seq: 2, schemaVersion: 2, publishedAt: 2000 },
  { configVersion: 'cfg-1', seq: 1, schemaVersion: 1, publishedAt: 1000 },
];

test('场景一【默认值指向】事故当天的启动快照：旧默认值被拒，绝不连测试库', () => {
  // 全新正式版机器：中心超时、无缓存、没有打包兜底，只剩代码默认值。
  const incidentSnapshot = {
    appId: 'mini-desktop',
    env: 'production',
    supportedSchema: 3,
    remote: { ok: false, reason: 'timeout' },
    cache: null,
    packaged: null,
    defaults: incidentDevDefaults,
  };
  const decision = resolveConfig(incidentSnapshot);

  // 旧实现这里会用 dev 默认值连上 test-db；新实现必须阻断。
  assert.equal(decision.decision, 'block');
  assert.equal(decision.ok, false);
  assert.equal(decision.errorPage.code, 'CONFIG_START_BLOCKED_ALL_SOURCES_FAILED');
  assert.match(decision.errorPage.contact.email, /@/);
  // 拒绝原因里必须能看到环境不一致（正式构建 vs 测试默认值）
  const defaultsTry = decision.tried.find((t) => t.source === 'defaults');
  assert.ok(defaultsTry.reason.includes('env_mismatch:record=test expected=production'));

  // 修复后的发布：运维写入指向生产的打包兜底，且打包门禁保证 env 一致。
  const fixedSnapshot = { ...incidentSnapshot, defaults: undefined, packaged: { record: prodBaked } };
  const fixed = resolveConfig(fixedSnapshot);
  assert.equal(fixed.decision, 'start');
  assert.equal(fixed.source, 'packaged');
  assert.equal(fixed.env, 'production');
  assert.equal(fixed.config.endpoints.database, 'db-prod.example.com:5432');
});

test('场景二【环境隔离】同一台机器正式版与测试版缓存互不串读', async () => {
  const store = createMemoryCacheStore();
  // 测试版先在共享机器上运行，写下测试环境缓存（旧实现用同一目录，会被正式版读到）。
  await store.write('mini-desktop/test/config-last-good.json', {
    appId: 'mini-desktop', env: 'test', configVersion: 'test-cfg', schemaVersion: 2,
    endpoints: { database: 'test-db.internal:5432' },
  });

  // 正式版启动：中心超时。它的隔离键是 production 路径，读不到测试缓存。
  const prodDecision = await loadStartupConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    fetchRemote: async () => ({ ok: false, reason: 'timeout' }),
    cacheStore: store,
    packagedRecord: prodBaked,
  });
  assert.equal(prodDecision.source, 'packaged');
  assert.equal(prodDecision.env, 'production');
  assert.equal(prodDecision.config.endpoints.database, 'db-prod.example.com:5432');

  // 测试版自己仍能读到自己的缓存
  const testDecision = await loadStartupConfig({
    appId: 'mini-desktop', env: 'test', supportedSchema: 2,
    fetchRemote: async () => ({ ok: false, reason: 'timeout' }),
    cacheStore: store,
  });
  assert.equal(testDecision.source, 'cache');
  assert.equal(testDecision.env, 'test');
});

test('场景三【版本协商】配置先改老客户端不崩；客户端先发则功能降级', () => {
  // 配置线先发布了 schema 5（含老客户端不认识的新字段）。
  const oldClient = negotiate({ supportedSchema: 2, clientVersion: '1.8.0' }, serverVersions);
  assert.equal(oldClient.ok, true);
  assert.equal(oldClient.configVersion, 'cfg-2');
  assert.ok(oldClient.schemaVersion <= 2); // 不会拿到带新字段的 cfg-5
  assert.equal(oldClient.downgraded, true);

  // 客户端线先发（支持 schema 5），服务端最新只有 schema 4（cfg-5 尚未发布）。
  const newClient = negotiate({ supportedSchema: 5, clientVersion: '5.0.0' }, serverVersions.slice(1));
  assert.equal(newClient.configVersion, 'cfg-4');
  assert.equal(newClient.clientAhead, true); // 新功能标记缺失 → 优雅不可用，而不是崩
});

test('场景四【留存九成】按在用分布定保留个数，剩余强制升级', () => {
  const distribution = [
    { clientVersion: '5.0.0', supportedSchema: 5, users: 700 },
    { clientVersion: '4.2.0', supportedSchema: 4, users: 200 },
    { clientVersion: '1.3.0', supportedSchema: 1, users: 100 },
  ];
  const plan = planRetention(distribution, serverVersions, { targetCoverage: 0.9 });
  // K=1 覆盖 70%；K=2 覆盖 90% 恰好达标 → 保留 cfg-5/cfg-4，cfg-1 队列强制升级
  assert.equal(plan.keepCount, 2);
  assert.ok(plan.coverage + 1e-12 >= 0.9);
  assert.equal(plan.uncoveredUsers, 100);
  assert.equal(plan.uncovered[0].clientVersion, '1.3.0');
  // 没有任何兼容版本的极端老客户端直接收到强制升级指令
  const forced = negotiate({ supportedSchema: 0 }, serverVersions);
  assert.equal(forced.decision, 'force_upgrade');
});

test('场景五【配置回滚】发现误配后一键切回，保留期覆盖最晚发现时间', () => {
  const history = createConfigHistory({ now: () => Date.UTC(2026, 11, 7) });
  history.publish({ version: 'cfg-good', record: { env: 'production', endpoints: { api: 'good.example.com' } }, publishedAt: Date.UTC(2026, 10, 20) });
  history.publish({ version: 'cfg-bad', record: { env: 'test', endpoints: { api: 'test-bad.example.com' } }, publishedAt: Date.UTC(2026, 11, 6) });

  // 最晚 6 天发现问题（检测滞后）→ 保留期至少 6 天，把窗口策略设为 7 天。
  const windowDays = retentionDaysFromDiscovery([3, 6, 2]);
  assert.equal(windowDays, 6);

  const rollback = history.rollbackTo('cfg-good', { by: 'sre', reason: '正式配置误改，紧急回滚' });
  assert.equal(rollback.ok, true);
  assert.equal(rollback.activeRecord.endpoints.api, 'good.example.com');
  assert.equal(history.current().restoredFrom, 'cfg-good');

  // 回滚后清理：7 天窗口内的版本都还在（cfg-good 发布于 17 天前……
  // 注意：回滚条目本身保护链；运维策略取 max(最晚发现, 回滚操作需要的追溯深度)）
  const pruned = history.prune({ at: Date.UTC(2026, 11, 7), maxDiscoveryDays: 30, keepLast: 3 });
  assert.deepEqual(pruned.pruned, []);
  assert.ok(pruned.retained.includes('cfg-good'));
});

test('验收【重放一致性】同一次启动重放两次，环境判定完全相同', () => {
  const replaySnapshot = {
    appId: 'mini-desktop',
    env: 'production',
    supportedSchema: 3,
    remote: { ok: false, reason: 'timeout' },
    cache: {
      record: {
        appId: 'mini-desktop', env: 'production', configVersion: 'cached-prod', schemaVersion: 3,
        endpoints: { api: 'https://api.example.com' },
      },
    },
    packaged: { record: prodBaked },
  };
  const runOnce = () => resolveConfig(structuredClone(replaySnapshot));
  const first = runOnce();
  const second = runOnce();
  assert.equal(first.env, 'production');
  assert.equal(second.env, first.env);
  assert.equal(second.source, first.source);
  assert.deepEqual(second, first);

  // 阻断路径同样可重放
  const blocked = { appId: 'mini-desktop', env: 'production', supportedSchema: 3 };
  assert.deepEqual(resolveConfig(blocked), resolveConfig(structuredClone(blocked)));
});
