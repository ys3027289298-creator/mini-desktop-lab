import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLACEMENT, BUILD_PATHS, DANGER_FRACTION,
  expectedAnnualMisses, simulateAnnualMisses, rankPlacements,
  comparePlacements, placementTimeModel, measureCertCheckLatency,
} from '../src/placement.mjs';
import { makeCertFixtures } from '../test-helpers/certs.mjs';

test('闭式漏检：方案 A 有 16 个/年的未覆盖路径事件，落入 30/365 窗口 → ≈1.315 次/年', () => {
  const missA = expectedAnnualMisses(PLACEMENT.scriptHead);
  assert.ok(Math.abs(missA - (6 + 8 + 2) * DANGER_FRACTION) < 1e-9);
  assert.ok(missA > 1.2 && missA < 1.4);
});

test('闭式漏检：方案 B 全部路径被 gate 覆盖 → 0', () => {
  assert.equal(expectedAnnualMisses(PLACEMENT.admissionGate), 0);
  for (const p of BUILD_PATHS) assert.equal(p.gateCovered, true, `${p.id} 必须被独立 gate 覆盖`);
});

test('方案 A 确实留下三类绕道路径；方案 B 没有', () => {
  const cmp = comparePlacements({ checkInProcMs: 0.2, cliProcessMs: 60 });
  const rowA = cmp.rows.find((r) => r.placement === PLACEMENT.scriptHead);
  const rowB = cmp.rows.find((r) => r.placement === PLACEMENT.admissionGate);
  assert.deepEqual(rowA.uncaughtPathClasses.sort(), ['ci_sign_only_job', 'legacy_branch_script', 'local_manual_sign']);
  assert.deepEqual(rowB.uncaughtPathClasses, []);
});

test('确定性仿真：固定种子可复现，100 年年均漏检与闭式值偏差 ≤20%', () => {
  const s1 = simulateAnnualMisses(PLACEMENT.scriptHead, { years: 200, seed: 42 });
  const s2 = simulateAnnualMisses(PLACEMENT.scriptHead, { years: 200, seed: 42 });
  assert.deepEqual(s1.perYear, s2.perYear);
  const formula = expectedAnnualMisses(PLACEMENT.scriptHead);
  const errPct = Math.abs(s1.annualized - formula) / formula * 100;
  assert.ok(errPct <= 20, `仿真年均 ${s1.annualized} 与公式 ${formula} 偏差 ${errPct.toFixed(1)}%`);
  assert.equal(simulateAnnualMisses(PLACEMENT.admissionGate).totalMisses, 0);
});

test('排序规则（漏检优先、耗时次之）选出独立准入 gate', () => {
  const ranked = rankPlacements([
    { placement: PLACEMENT.scriptHead, missesPerYear: 1.315, criticalPathAddedMs: 0.2 },
    { placement: PLACEMENT.admissionGate, missesPerYear: 0, criticalPathAddedMs: 15_060 },
  ]);
  assert.equal(ranked[0].placement, PLACEMENT.admissionGate);
  const cmp = comparePlacements({ checkInProcMs: 0.2, cliProcessMs: 60 });
  assert.equal(cmp.chosen, PLACEMENT.admissionGate);
  assert.deepEqual(cmp.ranked, [PLACEMENT.admissionGate, PLACEMENT.scriptHead]);
});

test('耗时模型：脚本内校验亚毫秒~毫秒级；独立 gate 进程含 Node 启动；独立 job 叠加编排开销', () => {
  const t = placementTimeModel({ checkInProcMs: 0.3, cliProcessMs: 70 });
  assert.equal(t[PLACEMENT.scriptHead].criticalPathAddedMs, 0.3);
  assert.equal(t.admissionGateStep.criticalPathAddedMs, 70);
  assert.ok(t[PLACEMENT.admissionGate].criticalPathAddedMs > 15_000);
});

test('实测证书判定延迟为正数且可重复采样', () => {
  const fx = makeCertFixtures();
  const lat = measureCertCheckLatency(fx.leafCert, { iterations: 200, now: fx.leafNotAfterMs - 60 * 864e5 });
  assert.ok(lat.medianMs > 0);
  assert.ok(lat.p95Ms >= lat.medianMs);
  assert.ok(lat.meanMs > 0);
});
