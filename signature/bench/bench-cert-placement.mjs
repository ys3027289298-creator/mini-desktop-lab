// 基准 1（结论 1 校准）：证书阈值公式 + 两种校验位置的漏检/耗时对照。
// 输出 JSON 报告；任一校准项超出 ±20% 或选型不是 admission_gate 时退出码 1。
// 运行：node signature/bench/bench-cert-placement.mjs

import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CERT_THRESHOLD_DAYS, CERT_LEAD_TIME_DAYS, certThresholdDays,
} from '../src/cert-policy.mjs';
import {
  PLACEMENT, comparePlacements, expectedAnnualMisses, simulateAnnualMisses,
  measureCertCheckLatency, DANGER_FRACTION, CI_GATE_JOB_OVERHEAD_MS, TYPICAL_BUILD_MS,
} from '../src/placement.mjs';
import { makeCertFixtures } from '../test-helpers/certs.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'src', 'admission-cli.mjs');
const report = { bench: 'cert-rule-and-placement', at: new Date().toISOString(), checks: [], metrics: {} };
const record = (name, ok, detail) => { report.checks.push({ name, ok, ...detail }); if (!ok) process.exitCode = 1; };
const pctErr = (measured, predicted) => Math.abs(measured - predicted) / predicted * 100;

// ---- 0. 真实证书夹具 ----
const fx = makeCertFixtures();

// ---- 1. 阈值闭式公式：10+7+5+8 = 30（题目锚点，必须精确）----
const formulaThreshold = certThresholdDays(CERT_LEAD_TIME_DAYS);
report.metrics.threshold = { components: CERT_LEAD_TIME_DAYS, formulaThreshold, constant: CERT_THRESHOLD_DAYS };
record('threshold_formula_equals_30', formulaThreshold === 30 && CERT_THRESHOLD_DAYS === 30,
  { predicted: 30, measured: formulaThreshold, errorPct: 0 });

// ---- 2. 漏检次数：闭式期望 vs 400 年确定性仿真（同口径，±20%）----
const missFormulaA = expectedAnnualMisses(PLACEMENT.scriptHead);
const simA = simulateAnnualMisses(PLACEMENT.scriptHead, { years: 400, seed: 20261203 });
const missFormulaB = expectedAnnualMisses(PLACEMENT.admissionGate);
const simB = simulateAnnualMisses(PLACEMENT.admissionGate, { years: 400, seed: 20261203 });
const missErrA = pctErr(simA.annualized, missFormulaA);
report.metrics.missesPerYear = {
  scriptHead: {
    formula: Number(missFormulaA.toFixed(3)),
    simulated400yAnnualized: Number(simA.annualized.toFixed(3)),
    worstYearMisses: simA.worstYearMisses,
    calibrationErrorPct: Number(missErrA.toFixed(2)),
  },
  admissionGate: { formula: missFormulaB, simulated: simB.annualized, worstYearMisses: simB.worstYearMisses },
  dangerFraction: Number(DANGER_FRACTION.toFixed(4)),
};
record('miss_model_formula_vs_simulation_within_20pct', missErrA <= 20,
  { predicted: Number(missFormulaA.toFixed(3)), measured: Number(simA.annualized.toFixed(3)), errorPct: Number(missErrA.toFixed(2)), limitPct: 20 });
record('gate_has_zero_misses', missFormulaB === 0 && simB.totalMisses === 0, { measured: simB.totalMisses });

// ---- 3. 构建耗时：实测规则判定延迟（含每次从 PEM 解析证书，等同脚本开头真实开销）+ 独立 gate CLI 新进程墙钟 ----
const checkLat = measureCertCheckLatency(fx.leafPem, { iterations: 2000, now: fx.leafNotAfterMs - 200 * 864e5 });

// CLI 新进程中位数（固定 --now 保证两次运行结论一致；健康证书 → exit 0）
const cliSamples = [];
for (let i = 0; i < 15; i++) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CLI, '--chain', fx.path('leaf.pem'), '--now', String(fx.leafNotAfterMs - 200 * 864e5)],
    { encoding: 'utf8' });
  cliSamples.push(performance.now() - t0);
  if (r.status !== 0) { record('cli_healthy_exit_0', false, { stderr: r.stderr, stdout: r.stdout?.slice(0, 300) }); break; }
}
cliSamples.sort((a, b) => a - b);
const cliMedian = cliSamples[Math.floor(cliSamples.length / 2)];

// 空 Node 进程基线，用来拆出「Node 启动+模块加载」部分
const bootSamples = [];
for (let i = 0; i < 15; i++) {
  const t0 = performance.now();
  spawnSync(process.execPath, ['-e', '0'], { encoding: 'utf8' });
  bootSamples.push(performance.now() - t0);
}
bootSamples.sort((a, b) => a - b);
const bootMedian = bootSamples[Math.floor(bootSamples.length / 2)];

report.metrics.buildTime = {
  certCheckInProcMedianMs: Number(checkLat.medianMs.toFixed(3)),
  certCheckP95Ms: Number(checkLat.p95Ms.toFixed(3)),
  gateCliFreshProcessMedianMs: Number(cliMedian.toFixed(1)),
  emptyNodeBootMedianMs: Number(bootMedian.toFixed(1)),
  ciGateJobOverheadAssumedMs: CI_GATE_JOB_OVERHEAD_MS,
  typicalBuildMs: TYPICAL_BUILD_MS,
  scriptHeadAddedMs: Number(checkLat.medianMs.toFixed(3)),
  gateJobCriticalPathAddedMs: Number((cliMedian + CI_GATE_JOB_OVERHEAD_MS).toFixed(0)),
  gateOverheadRatioOfTypicalBuild: Number(((cliMedian + CI_GATE_JOB_OVERHEAD_MS) / TYPICAL_BUILD_MS * 100).toFixed(2)) + '%',
  ciOverheadSensitivity: { minMs: 10_000, maxMs: 20_000, overheadRatioRangePct: [
    Number(((cliMedian + 10_000) / TYPICAL_BUILD_MS * 100).toFixed(2)),
    Number(((cliMedian + 20_000) / TYPICAL_BUILD_MS * 100).toFixed(2)),
  ] },
};
record('cert_check_is_cheap_under_5ms_median', checkLat.medianMs < 5, { measuredMs: Number(checkLat.medianMs.toFixed(3)), limitMs: 5 });
record('gate_cli_under_500ms_median', cliMedian < 500, { measuredMs: Number(cliMedian.toFixed(1)), limitMs: 500 });

// ---- 4. 选型：同一口径 comparePlacements，排序第一必须是独立 gate ----
const cmp = comparePlacements({ checkInProcMs: checkLat.medianMs, cliProcessMs: cliMedian });
report.metrics.decision = { rule: cmp.rule, ranked: cmp.ranked, chosen: cmp.chosen };
record('placement_choice_is_admission_gate', cmp.chosen === PLACEMENT.admissionGate, { ranked: cmp.ranked });

// ---- 5. 确定性：同一 CLI 输入两次 stdout 完全一致 ----
const nowArg = String(fx.leafNotAfterMs - 15 * 864e5); // 低于阈值 → exit 2
fx.writeFile('chain-bench.pem', fx.chainPemBundle);
const c1 = spawnSync(process.execPath, [CLI, '--chain', fx.path('chain-bench.pem'), '--now', nowArg], { encoding: 'utf8' });
const c2 = spawnSync(process.execPath, [CLI, '--chain', fx.path('chain-bench.pem'), '--now', nowArg], { encoding: 'utf8' });
record('cli_double_run_identical_verdict', c1.stdout === c2.stdout && c1.status === 2 && c2.status === 2,
  { status1: c1.status, status2: c2.status });

report.allWithin20pct = report.checks.every((c) => c.ok);
console.log(JSON.stringify(report, null, 2));
if (!report.allWithin20pct) {
  console.error('BENCH FAILED: 存在未通过的校准项');
  process.exit(1);
}
