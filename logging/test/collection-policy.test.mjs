import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTimeToLocate, privacyRisk, evaluateStrategy,
  compareCollectionStrategies, mulberry32, STRATEGY_IDS,
} from '../src/collection.mjs';
import { MiB } from '../src/rotation.mjs';

test('TTD 模型：主动导出 ≈ 用户发现延迟+打包+工单流转；自动上传 ≈ 秒级+入库', () => {
  const manual = estimateTimeToLocate('manualExport');
  const auto = estimateTimeToLocate('autoUpload');
  // 默认参数：30 + 3/60 + 15 + 10 = 55.05 分钟
  assert.ok(Math.abs(manual - 55.05) < 1e-9, `manual=${manual}`);
  // 1/60 + 20/60 + 2 ≈ 2.35 分钟
  assert.ok(Math.abs(auto - 2.35) < 1e-9, `auto=${auto}`);
  assert.ok(auto < manual / 20, '自动上传定位耗时应小一个量级以上');
});

test('TTD 支持参数注入（仿真分布用）', () => {
  const m = estimateTimeToLocate('manualExport', { userAckDelayMin: 120, ticketQueueMin: 5 });
  assert.equal(m, 120 + 3 / 60 + 5 + 10);
});

test('隐私风险：默认主动导出（当次显式操作+脱敏）很低', () => {
  const r = privacyRisk('manualExport');
  assert.ok(r >= 0 && r <= 1);
  assert.ok(r < 0.1, `manual risk=${r}`);
});

test('隐私风险：自动上传无同意时合规缺口主导，风险高', () => {
  const r = privacyRisk('autoUpload', { consent: 'none' });
  assert.ok(r > 0.4, `auto-no-consent risk=${r}`);
});

test('隐私风险：自动上传有 explicit-opt-in + 脱敏 + TLS 时降到低位', () => {
  const r = privacyRisk('autoUpload', { consent: 'explicit-opt-in', redaction: true, tls: true });
  assert.ok(r < 0.15, `auto-consent risk=${r}`);
});

test('脱敏关闭会显著抬高风险（统一脱敏的价值）', () => {
  const withRedaction = privacyRisk('manualExport', { redaction: true });
  const without = privacyRisk('manualExport', { redaction: false });
  assert.ok(without > withRedaction * 2);
});

test('compare：默认产品状态（无同意流）选中用户主动导出，自动上传被合规闸门排除', () => {
  const r = compareCollectionStrategies({ consent: 'none' });
  assert.deepEqual(r.ranked, ['manualExport']);
  assert.equal(r.selected, 'manualExport');
  assert.equal(r.eligibility.autoUpload, false);
  assert.equal(r.eligibility.manualExport, true);
  const autoRow = r.rows.find((x) => x.id === 'autoUpload');
  const manualRow = r.rows.find((x) => x.id === 'manualExport');
  assert.ok(autoRow.ttdMinutes < manualRow.ttdMinutes); // 自动确实更快
  assert.ok(autoRow.privacyRisk > manualRow.privacyRisk); // 但风险更高
  assert.match(r.reason, /合规闸门/);
});

test('compare：存在显式同意且等权时，自动上传凭 TTD 优势胜出', () => {
  const r = compareCollectionStrategies({ consent: 'explicit-opt-in', ttdWeight: 0.5, privacyWeight: 0.5 });
  assert.equal(r.eligibility.autoUpload, true);
  assert.equal(r.selected, 'autoUpload');
  assert.deepEqual(r.ranked, ['autoUpload', 'manualExport']);
});

test('隐私权重 1 时：无同意闸门仍选主动导出；有显式同意时两轴风险都低、排序由风险微差决定', () => {
  const gated = compareCollectionStrategies({ consent: 'none', ttdWeight: 0, privacyWeight: 1 });
  assert.equal(gated.selected, 'manualExport'); // 合规闸门优先于加权分数
  const consents = compareCollectionStrategies({ consent: 'explicit-opt-in', ttdWeight: 0, privacyWeight: 1 });
  assert.equal(consents.eligibility.autoUpload, true);
  // explicit-opt-in 下 auto 隐私风险 0.023 < manual 0.028（TLS 直连传输项更低）
  const autoRow = consents.rows.find((r) => r.id === 'autoUpload');
  const manualRow = consents.rows.find((r) => r.id === 'manualExport');
  assert.ok(autoRow.privacyRisk < manualRow.privacyRisk);
  assert.equal(consents.selected, 'autoUpload');
});

test('无同意时加权分数可能偏向更快的自动上传，但闸门取消其资格（合规不是装饰）', () => {
  const r = compareCollectionStrategies({ consent: 'none', ttdWeight: 0.5, privacyWeight: 0.5 });
  const autoRow = r.rows.find((x) => x.id === 'autoUpload');
  const manualRow = r.rows.find((x) => x.id === 'manualExport');
  assert.ok(autoRow.score > manualRow.score); // 纯加权会选 auto
  assert.equal(r.selected, 'manualExport');   // 闸门后实际选 manual
});

test('权重和不为 1 抛错', () => {
  assert.throws(() => compareCollectionStrategies({ ttdWeight: 0.7, privacyWeight: 0.2 }), /之和必须为 1/);
});

test('evaluateStrategy 两轴指标齐全且在界内', () => {
  const e = evaluateStrategy('manualExport');
  for (const k of ['ttdMinutes', 'privacyRisk', 'ttdUtility', 'privacyUtility']) {
    assert.ok(typeof e[k] === 'number', `${k} 应为数字`);
  }
  assert.ok(e.ttdUtility > 0 && e.ttdUtility <= 1);
  assert.ok(e.privacyUtility >= 0 && e.privacyUtility <= 1);
  // 加权 score 在 compare 行上给出
  const cmp = compareCollectionStrategies({ consent: 'explicit-opt-in' });
  assert.ok(typeof cmp.rows[0].score === 'number');
});

test('对照结果确定性：同输入两次 deepEqual', () => {
  const a = compareCollectionStrategies({ consent: 'none' });
  const b = compareCollectionStrategies({ consent: 'none' });
  assert.deepEqual(a, b);
});

test('mulberry32 固定种子序列可复现', () => {
  const a = mulberry32(20261203);
  const b = mulberry32(20261203);
  const seqA = Array.from({ length: 10 }, () => a());
  const seqB = Array.from({ length: 10 }, () => b());
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA[0] > 0 && seqA[0] < 1);
});

test('策略 id 集合稳定（报告/bench 依赖）', () => {
  assert.deepEqual(STRATEGY_IDS, ['manualExport', 'autoUpload']);
});

test('包体积参数影响隐私风险中的数据范围项', () => {
  const small = privacyRisk('manualExport', { packageBytes: 0.5 * MiB });
  const large = privacyRisk('manualExport', { packageBytes: 20 * MiB });
  assert.ok(large > small);
});
