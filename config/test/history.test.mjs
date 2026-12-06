
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createConfigHistory,
  retentionDaysFromDiscovery,
  isWithinRetention,
  planRollbackTarget,
  DAY_MS,
} from '../src/history.mjs';

test('历史：发布、当前版本、按版本查询与列表', () => {
  const h = createConfigHistory({ now: () => 1000 });
  h.publish({ version: 'v1', record: { env: 'production', n: 1 }, by: 'ops' });
  h.publish({ version: 'v2', record: { env: 'production', n: 2 }, by: 'ops' });
  assert.equal(h.current().version, 'v2');
  assert.equal(h.get('v1').record.n, 1);
  assert.equal(h.list().length, 2);
});

test('历史：重复版本号拒绝写入（append-only 不可覆盖）', () => {
  const h = createConfigHistory();
  h.publish({ version: 'v1', record: {} });
  assert.throws(() => h.publish({ version: 'v1', record: {} }), /duplicate config history version/);
  assert.throws(() => h.publish({ record: {} }), /requires a version/);
});

test('回滚：一键切回旧版生成 restoredFrom 审计条目，生效内容与旧版一致', () => {
  const h = createConfigHistory({ now: () => 5000 });
  h.publish({ version: 'v1', record: { env: 'production', endpoints: { api: 'good.example.com' } }, by: 'ops', publishedAt: 1000 });
  h.publish({ version: 'v2', record: { env: 'test', endpoints: { api: 'test-bad.example.com' } }, by: 'ops', publishedAt: 2000 });

  const result = h.rollbackTo('v1', { by: 'sre-oncall', reason: 'v2 误指向测试环境' });
  assert.equal(result.ok, true);
  assert.equal(result.restoredVersion, 'v1');
  assert.equal(result.activeRecord.endpoints.api, 'good.example.com');

  const current = h.current();
  assert.equal(current.kind, 'rollback');
  assert.equal(current.restoredFrom, 'v1');
  assert.equal(current.rolledBackFrom, 'v2');
  assert.equal(current.by, 'sre-oncall');
  assert.match(current.note, /误指向测试环境/);

  // 旧版本条目原样保留，审计链完整
  const list = h.list();
  assert.equal(list.length, 3);
  assert.ok(list.some((e) => e.version === 'v1' && e.kind === 'publish'));
  assert.ok(list.some((e) => e.version === 'v2' && e.kind === 'publish'));
});

test('回滚：目标版本不存在时返回明确失败而不是抛异常', () => {
  const h = createConfigHistory();
  h.publish({ version: 'v1', record: {} });
  const result = h.rollbackTo('v99');
  assert.deepEqual(result, { ok: false, reason: 'version_not_found', version: 'v99' });
});

test('回滚规划：推荐问题版本之前的最近一次发布', () => {
  const h = createConfigHistory();
  h.publish({ version: 'v1', record: {} });
  h.publish({ version: 'v2', record: {} });
  h.publish({ version: 'v3', record: {} });
  assert.equal(planRollbackTarget(h, 'v3'), 'v2');
  assert.equal(planRollbackTarget(h, 'v2'), 'v1');
  assert.equal(planRollbackTarget(h, 'v1'), null);
});

test('保留期天数由回滚问题的最晚发现时间决定（取最大检测滞后）', () => {
  assert.equal(retentionDaysFromDiscovery([1, 2, 5, 3]), 5);
  assert.equal(retentionDaysFromDiscovery([], ), 0);
  assert.equal(retentionDaysFromDiscovery(null), 0);
});

test('保留判定：窗口内保留、超窗可清理', () => {
  const now = 100 * DAY_MS;
  const entry = { publishedAt: now - 31 * DAY_MS };
  assert.equal(isWithinRetention(entry, { now, maxDiscoveryDays: 30 }), false);
  assert.equal(isWithinRetention({ publishedAt: now - 29 * DAY_MS }, { now, maxDiscoveryDays: 30 }), true);
});

test('清理：超过最晚发现窗口的旧发布被清除，当前版本与最近条目受保护', () => {
  const NOW = 100 * DAY_MS;
  const h = createConfigHistory({ now: () => NOW });
  h.publish({ version: 'old-a', record: {}, publishedAt: 10 * DAY_MS }); // 90 天前
  h.publish({ version: 'old-b', record: {}, publishedAt: 20 * DAY_MS }); // 80 天前
  h.publish({ version: 'cur', record: {}, publishedAt: NOW - 1 * DAY_MS });

  const result = h.prune({ at: NOW, maxDiscoveryDays: 30, keepLast: 1 });
  assert.deepEqual(result.pruned.sort(), ['old-a', 'old-b']);
  assert.deepEqual(result.retained, ['cur']);
  // 清理后仍可回滚到受保护的当前链
  assert.equal(h.get('cur').version, 'cur');
});

test('清理：keepLast 为连续回滚保留最近 N 条，即使略超窗口也不删', () => {
  const NOW = 100 * DAY_MS;
  const h = createConfigHistory({ now: () => NOW });
  h.publish({ version: 'ancient', record: {}, publishedAt: 50 * DAY_MS }); // 50 天前，超窗
  h.publish({ version: 'recent-1', record: {}, publishedAt: NOW - 35 * DAY_MS }); // 超窗但在最近 2 条
  h.publish({ version: 'current', record: {}, publishedAt: NOW });

  const result = h.prune({ at: NOW, maxDiscoveryDays: 30, keepLast: 2 });
  assert.deepEqual(result.pruned, ['ancient']);
  assert.deepEqual(result.retained, ['recent-1', 'current']);
});

test('确定性：固定时钟下同一历史操作序列产出相同结果', () => {
  const make = () => {
    let t = 0;
    const h = createConfigHistory({ now: () => t });
    h.publish({ version: 'v1', record: { a: 1 }, publishedAt: 0 });
    t = 1000;
    h.publish({ version: 'v2', record: { a: 2 }, publishedAt: 1000 });
    h.rollbackTo('v1', { by: 'ops', reason: 'r', at: 2000 });
    return h.list();
  };
  assert.deepEqual(make(), make());
});
