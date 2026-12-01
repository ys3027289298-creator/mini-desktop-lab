// 风险门确定性回归：P(审核漏过) × impact 与容忍度的裁决，
// 以及「同一套插件清单评两次必须给同样结论」（含插件顺序/键序打乱）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideRoute,
  evaluateManifest,
  riskScore,
  mustUseFd,
  estimateAuditMissProbability,
  DEFAULT_TOLERANCE,
} from '../src/risk-decision.mjs';

test('riskScore 就是概率乘影响', () => {
  assert.equal(riskScore({ auditMissProbability: 0.02, impact: 1 }), 0.02);
  assert.equal(riskScore({ auditMissProbability: 0.5, impact: 0.2 }), 0.1);
});

test('乘积严格超过容忍度才裁决 fd；相等走审核路线并标记 atThreshold', () => {
  const over = decideRoute({ auditMissProbability: 0.02, impact: 1, tolerance: 0.01 });
  assert.equal(over.route, 'fd-file-descriptor');
  assert.equal(over.mustUseFd, true);
  assert.equal(mustUseFd({ auditMissProbability: 0.6, impact: 0.2, tolerance: 0.1 }), true);

  const equal = decideRoute({ auditMissProbability: 0.01, impact: 1, tolerance: 0.01 });
  assert.equal(equal.route, 'audit-process');
  assert.equal(equal.atThreshold, true);
  assert.equal(equal.margin, 0);

  const under = decideRoute({ auditMissProbability: 0.001, impact: 1, tolerance: 0.01 });
  assert.equal(under.route, 'audit-process');
});

test('默认容忍度是 0.01 且可被覆盖', () => {
  assert.equal(DEFAULT_TOLERANCE, 0.01);
  assert.equal(decideRoute({ auditMissProbability: 0.005, impact: 1 }).route, 'audit-process');
  assert.equal(
    decideRoute({ auditMissProbability: 0.005, impact: 1, tolerance: 0.001 }).route,
    'fd-file-descriptor',
  );
});

test('非法概率/影响抛 RangeError，不静默放行', () => {
  assert.throws(() => riskScore({ auditMissProbability: 1.2, impact: 1 }), RangeError);
  assert.throws(() => riskScore({ auditMissProbability: -0.1, impact: 1 }), RangeError);
  assert.throws(() => riskScore({ auditMissProbability: 0.5, impact: -1 }), RangeError);
  assert.throws(() => decideRoute({ auditMissProbability: 'x', impact: 1 }), RangeError);
});

test('同一清单两次评估 deepEqual；插件顺序与键序打乱结论不变', () => {
  const m1 = {
    tolerance: 0.01,
    plugins: [
      { id: 'plugin-b', auditMissProbability: 0.05, impact: 1 },
      { id: 'plugin-a', auditMissProbability: 0.01, impact: 0.2 },
    ],
  };
  const r1 = evaluateManifest(m1);
  const r2 = evaluateManifest(JSON.parse(JSON.stringify(m1)));
  assert.deepEqual(r2, r1);

  // 逆序 + 每个对象键序重排
  const m2 = {
    plugins: [
      { impact: 0.2, id: 'plugin-a', auditMissProbability: 0.01 },
      { auditMissProbability: 0.05, impact: 1, id: 'plugin-b' },
    ],
    tolerance: 0.01,
  };
  const r3 = evaluateManifest(m2);
  assert.deepEqual(r3, r1);

  // 核心裁决字段在重复评估间完全稳定
  for (let i = 0; i < 5; i += 1) {
    const r = evaluateManifest([...m1.plugins].reverse());
    assert.equal(r.route, r1.route);
    assert.equal(r.worstPluginId, r1.worstPluginId);
    assert.equal(r.risk, r1.risk);
    assert.deepEqual(r.plugins.map((p) => p.id), ['plugin-a', 'plugin-b']); // 输出按 id 排序
  }
  assert.equal(r1.worstPluginId, 'plugin-b');
  assert.equal(r1.risk, 0.05);
  assert.equal(r1.route, 'fd-file-descriptor');
  assert.equal(r1.deterministic, true);
});

test('清单支持纯字符串 id 数组与 { plugins } 两种形态', () => {
  const r = evaluateManifest(['x', 'y']);
  assert.equal(r.plugins.length, 2);
  assert.equal(r.plugins[0].id, 'x');
  assert.equal(r.route, 'audit-process'); // 缺省概率 0 → risk 0
  assert.equal(r.worstPluginId, 'x'); // 并列时按 id 字典序
});

test('审核控制估计器是确定性的固定权重模型', () => {
  const all = {
    manualCodeReview: true,
    automatedScan: true,
    manifestLeastPrivilege: true,
    pathBypassTests: true,
    signedPackage: true,
    cleanAuditHistory: true,
  };
  assert.equal(estimateAuditMissProbability(all), 0.02); // 全控制 → 残余地板
  assert.equal(estimateAuditMissProbability({}), 1); // 无控制 → 1
  const one = estimateAuditMissProbability({ manualCodeReview: true });
  assert.equal(one, estimateAuditMissProbability({ manualCodeReview: true }));
  assert.ok(one > 0.02 && one < 1);
  // 控制越多漏过概率越低（单调）
  const none = estimateAuditMissProbability({});
  const some = estimateAuditMissProbability({ manualCodeReview: true, automatedScan: true });
  const many = estimateAuditMissProbability({ ...all, signedPackage: false });
  assert.ok(none > some && some > many);
});
