
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHANNELS,
  DEFAULTS,
  aggregationWindowMs,
  createNotificationCenter,
  replay,
} from '../src/notification.mjs';

const T0 = 1_000_000;
const mkt = (i, at) => ({ id: `m${i}`, type: 'promo', at });
const txn = (i, at) => ({ id: `t${i}`, type: 'order_paid', at });

function grantedCenter(clockStart = T0) {
  const c = createNotificationCenter({ clock: () => clockStart });
  c.requestPermission(true, clockStart);
  return c;
}

test('未授权时一律不投递', () => {
  const c = createNotificationCenter();
  assert.equal(c.push(mkt(1, T0)).reason, 'permission');
  assert.equal(c.displayCount(), 0);
});

test('冷启动不申请：初始状态是 not-determined', () => {
  assert.equal(createNotificationCenter().permissionState(), 'not-determined');
});

test('被拒后 7 天内不引导，冷却到点才引导', () => {
  const c = createNotificationCenter();
  c.requestPermission(false, T0);
  assert.equal(c.shouldGuide(T0), false);
  assert.equal(c.shouldGuide(T0 + DEFAULTS.guideCooldownMs - 1), false);
  assert.equal(c.shouldGuide(T0 + DEFAULTS.guideCooldownMs), true);
});

test('引导一次后再冷却 7 天', () => {
  const c = createNotificationCenter();
  c.requestPermission(false, T0);
  const at = T0 + DEFAULTS.guideCooldownMs;
  assert.equal(c.shouldGuide(at), true);
  c.markGuided(at);
  assert.equal(c.shouldGuide(at + 1), false);
  assert.equal(c.shouldGuide(at + DEFAULTS.guideCooldownMs), true);
});

test('授权后不再引导', () => {
  const c = createNotificationCenter();
  c.requestPermission(false, T0);
  c.requestPermission(true, T0 + 1000);
  assert.equal(c.shouldGuide(T0 + DEFAULTS.guideCooldownMs * 2), false);
});

test('分级：交易类高等级不聚合，营销类低等级可聚合', () => {
  assert.equal(CHANNELS.transaction.importance, 4);
  assert.equal(CHANNELS.transaction.aggregate, false);
  assert.equal(CHANNELS.marketing.importance, 2);
  assert.equal(CHANNELS.marketing.aggregate, true);
  assert.notEqual(CHANNELS.transaction.group, CHANNELS.marketing.group);
});

test('低速率逐条发，不聚合', () => {
  const c = grantedCenter();
  for (let i = 1; i <= 5; i++) {
    const at = T0 + i * 1000;
    c.push(mkt(i, at), at);
  }
  assert.equal(c.displayCount(), 5);
  assert.ok(c.displayed().every((n) => n.kind === 'single'));
});

test('窗口在占用率 0.7 以下为 0，到线才启动', () => {
  assert.equal(aggregationWindowMs(0), 0);
  assert.equal(aggregationWindowMs(6), 0); // 6/10 = 0.6
  assert.ok(aggregationWindowMs(7) > 0); // 7/10 = 0.7
});

test('速率越接近阈值，聚合窗口越长（单调）', () => {
  const seq = [7, 8, 9, 9.5, 9.9].map((r) => aggregationWindowMs(r));
  for (let i = 1; i < seq.length; i++) assert.ok(seq[i] > seq[i - 1]);
});

test('窗口公式与基准值对得上：7 条/分钟时为 70 秒', () => {
  // W = 30s × (0.7 / 0.3) = 70s
  assert.equal(aggregationWindowMs(7), 70_000);
});

test('窗口上限钳到 10 分钟', () => {
  assert.equal(aggregationWindowMs(9.99), DEFAULTS.windowMaxMs);
});

test('高速率营销事件被聚合成一条摘要', () => {
  const c = grantedCenter();
  for (let i = 1; i <= 12; i++) {
    const at = T0 + i * 1000;
    c.push(mkt(i, at), at);
  }
  c.flush(T0 + 20_000);
  const notes = c.displayed();
  assert.equal(notes.length, 7); // 前 6 条逐条 + 1 条聚合摘要
  const agg = notes.find((n) => n.kind === 'aggregate');
  assert.equal(agg.count, 6);
  assert.deepEqual(agg.ids, ['m7', 'm8', 'm9', 'm10', 'm11', 'm12']);
});

test('交易类任何速率都逐条发，且不与营销事件混批', () => {
  const c = grantedCenter();
  // 两通道分开压：交易事件穿插时会冲刷营销批次（见下一用例），这里各自验证
  for (let i = 1; i <= 12; i++) {
    const at = T0 + i;
    c.push(txn(i, at), at);
  }
  for (let i = 1; i <= 12; i++) {
    const at = T0 + 100_000 + i * 1000;
    c.push(mkt(i, at), at);
  }
  c.flush(T0 + 200_000);
  const txnNotes = c.displayed().filter((n) => n.channel === 'transaction');
  assert.equal(txnNotes.length, 12);
  assert.ok(txnNotes.every((n) => n.kind === 'single'));
  const mktNotes = c.displayed().filter((n) => n.channel === 'marketing');
  assert.ok(mktNotes.some((n) => n.kind === 'aggregate')); // 营销侧仍然发生聚合
});

test('交易事件到来会先冲刷营销批次，顺序保持', () => {
  const c = grantedCenter();
  for (let i = 1; i <= 10; i++) {
    const at = T0 + i * 1000;
    c.push(mkt(i, at), at); // 第 7 条起进批次
  }
  const txnAt = T0 + 11_000;
  c.push(txn(1, txnAt), txnAt);
  const beforeTxn = c.displayed().filter((n) => n.at <= txnAt);
  assert.equal(beforeTxn[beforeTxn.length - 1].kind, 'single'); // 最后是交易单条
  assert.ok(beforeTxn.some((n) => n.kind === 'aggregate')); // 批次已被冲掉
});

test('免打扰下营销不显示但仍占速率，交易照常显示', () => {
  const c = grantedCenter();
  c.setDnd(true);
  for (let i = 1; i <= 5; i++) {
    const at = T0 + i * 1000;
    const r = c.push(mkt(i, at), at);
    assert.equal(r.displayed, false);
  }
  assert.equal(c.currentRate(T0 + 5000), 5);
  const r = c.push(txn(1, T0 + 6000), T0 + 6000);
  assert.equal(r.displayed, true);
});

test('超过每秒 20 条硬限被本地拦截', () => {
  const c = grantedCenter();
  let rejected = 0;
  for (let i = 1; i <= 25; i++) {
    if (!c.push(txn(i, T0), T0).ok) rejected++;
  }
  assert.equal(rejected, 5);
  assert.equal(c.displayCount(), 20);
});

test('批次窗口到期自动冲刷并开新批次', () => {
  // 小窗口参数：7 条/分钟时窗口 ≈ 2.33s；事件压在 10s 内保证速率窗不滑空
  const c = createNotificationCenter({
    ...DEFAULTS,
    windowBaseMs: 1000,
    windowMaxMs: 10_000,
  });
  c.requestPermission(true, T0);
  for (let i = 1; i <= 8; i++) {
    const at = T0 + i * 1000;
    c.push(mkt(i, at), at); // 第 7、8 条进批次，窗口 2.33s
  }
  const at9 = T0 + 11_000;
  c.push(mkt(9, at9), at9); // 距批次起点 4s > 2.33s，先冲刷再入新批次
  const aggs = c.displayed().filter((n) => n.kind === 'aggregate');
  assert.equal(aggs.length, 1);
  assert.equal(aggs[0].count, 2);
  c.flush(T0 + 13_000); // 新批次再冲刷一次
  assert.equal(c.displayed().filter((n) => n.kind === 'aggregate').length, 2);
});

test('未知类型被拒', () => {
  const c = grantedCenter();
  assert.equal(c.push({ id: 'x', type: 'nope', at: T0 }).reason, 'unknown_type');
});

test('重放两次显示条数与内容完全一致', () => {
  const events = [];
  for (let i = 1; i <= 20; i++) events.push(mkt(i, T0 + i * 1000));
  for (let i = 1; i <= 5; i++) events.push(txn(i, T0 + i * 1500));
  const a = replay(events);
  const b = replay(events);
  assert.deepEqual(a, b);
});

test('乱序输入重放结果等价于按时序输入', () => {
  const events = [];
  for (let i = 1; i <= 15; i++) events.push(mkt(i, T0 + i * 1000));
  const shuffled = [...events].reverse();
  assert.deepEqual(replay(shuffled), replay(events));
});

test('空序列重放安全', () => {
  assert.deepEqual(replay([]), []);
});

test('阈值误差不超过两成：8、10、12 条/分钟下窗口均在触发后启动', () => {
  for (const threshold of [8, 10, 12]) {
    const cfg = { ...DEFAULTS, rateThresholdPerMin: threshold };
    assert.equal(aggregationWindowMs(Math.floor(threshold * 0.6), cfg), 0);
    assert.ok(aggregationWindowMs(Math.ceil(threshold * 0.7), cfg) > 0);
  }
});
