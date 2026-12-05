
// 跑 sync 三结论的确定性仿真，写出 sync/bench/results.json。
// 退出码 0 表示：重放两次指纹一致、版本规则 0 错 0 漏、改名不产生多余身份、
// 时间模型与仿真误差 ≤ 20%。
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScenario, mtimeModelError, strategyRows, closedFormMtimeWrongRate, DEFAULT_PARAMS } from './sim.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, 'results.json');

function main() {
  const base = runScenario({ files: 20000, seed: 1 });
  const replay = runScenario({ files: 20000, seed: 1 });
  const other = runScenario({ files: 20000, seed: 2 });
  const model = mtimeModelError({ files: 20000, seed: 1 });

  // 时钟误差/同步窗口敏感性：结论方向不变
  const sensitivity = [
    { skewSeconds: 60, windowSeconds: 3600 },
    { skewSeconds: 180, windowSeconds: 3600 },
    { skewSeconds: 300, windowSeconds: 86400 },
  ].map((p) => {
    const r = runScenario({ files: 20000, seed: 1, ...p });
    return {
      ...p,
      measuredMtimeWrongRate: r.rates.mtimeWrongRate,
      closedForm: closedFormMtimeWrongRate(p.skewSeconds, p.windowSeconds),
      versionWrongRate: r.rates.versionWrongRate,
      trueConflictRate: r.rates.trueConflictRate,
    };
  });

  const strategies = strategyRows(base);
  const params = { ...DEFAULT_PARAMS, seed: 1 };

  const checks = [
    { name: 'replay_fingerprint_equal', ok: base.fingerprint === replay.fingerprint },
    { name: 'true_conflict_rate_matches_model', ok: within(base.rates.trueConflictRate, base.params.pEditA * base.params.pEditB * (1 - base.params.pSameContent), 0.2) },
    { name: 'false_synced_new_is_zero', ok: base.rates.falseSyncedRateNew === 0 },
    { name: 'version_rule_no_error', ok: base.rates.versionWrongRate === 0 && base.rates.versionMissedRate === 0 },
    { name: 'rename_no_extra_identity', ok: base.counts.recoveredDuplicates === 0 },
    { name: 'mtime_model_within_20pct', ok: model.relativeError <= 0.2 },
    { name: 'strategy_choice_stable', ok: strategies[0].strategy === 'version_explicit' && other.counts.trueConflicts > 0 },
    { name: 'sensitivity_version_stable', ok: sensitivity.every((s) => s.versionWrongRate === 0) },
  ];

  const result = {
    generatedBy: 'sync/bench/sim.mjs',
    params,
    counts: base.counts,
    rates: base.rates,
    model: { predictedMtimeWrongRate: model.predicted, measuredMtimeWrongRate: model.measured, relativeError: model.relativeError },
    sensitivity,
    strategies,
    fingerprints: { base: base.fingerprint, replay: replay.fingerprint, seed2: other.fingerprint },
    checks,
    ok: checks.every((c) => c.ok),
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
  console.log(`fingerprint ${base.fingerprint} -> ${outPath}`);
  if (!result.ok) process.exitCode = 1;
}

function within(actual, expected, tol) {
  if (expected === 0) return actual === 0;
  return Math.abs(actual - expected) / expected <= tol;
}

main();
