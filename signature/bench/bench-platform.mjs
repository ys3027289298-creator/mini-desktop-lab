// 基准 3（结论 3 校准）：macOS 公证长等的轮询耗时模型 vs 实测；长等策略 vs 10 分钟短超时对照；
// 三平台流程用 mock runner 跑通。输出 JSON；校准超 ±20% 或流程结论错误则退出 1。
// 运行：node signature/bench/bench-platform.mjs

import { performance } from 'node:perf_hooks';
import {
  NOTARIZE_POLICY, waitForNotarization, executePlatformFlow,
} from '../src/platform-flow.mjs';
import { evaluateSignedPackage, stableConclusion } from '../src/release-gate.mjs';
import { sign } from '../src/signature.mjs';
import { makeCertFixtures } from '../test-helpers/certs.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { bench: 'multi-platform-flow', at: new Date().toISOString(), checks: [], metrics: {} };
const record = (name, ok, detail) => { report.checks.push({ name, ok, ...detail }); if (!ok) process.exitCode = 1; };
const pctErr = (m, p) => Math.abs(m - p) / p * 100;
const fx = makeCertFixtures();

// ---- 1. 公证轮询耗时校准（真实短定时器压缩）----
// 策略：轮询间隔 I=25ms；第 K=12 次轮询返回 accepted；每次 poll 模拟 P=2ms 工作。
// 闭式墙钟 ≈ K*P + (K-1)*I。
const I = 25, K = 12, P = 2;
const compressedPolicy = { ...NOTARIZE_POLICY, pollIntervalMs: I, maxWaitMs: 10_000 };
let polls = 0;
const pollWork = async () => { await sleep(P); polls += 1; return polls >= K ? { status: 'accepted' } : { status: 'in_progress' }; };
const predictedWait = K * P + (K - 1) * I;
const t0 = performance.now();
const waited = await waitForNotarization({ submissionId: 's', poll: pollWork, policy: compressedPolicy });
const measuredWait = performance.now() - t0;
const errPct = pctErr(measuredWait, predictedWait);
report.metrics.notarizePollCalibration = {
  intervalMs: I, pollsToAccepted: K, pollWorkMs: P,
  predictedElapsedMs: predictedWait,
  measuredElapsedMs: Number(measuredWait.toFixed(1)),
  calibrationErrorPct: Number(errPct.toFixed(2)),
  waiterReportedPolls: waited.polls,
};
record('notarize_poll_elapsed_within_20pct', errPct <= 20 && waited.polls === K,
  { predicted: predictedWait, measured: Number(measuredWait.toFixed(1)), errorPct: Number(errPct.toFixed(2)), limitPct: 20 });

// ---- 2. 长等能力：虚拟时钟下 3 小时公证被 4h 策略等到；10 分钟短超时被误杀 ----
function virtualClock(start = 0) {
  let t = start;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}
const vcLong = virtualClock();
let longPolls = 0;
const threeHours = 3 * 3600_000;
const longRes = await waitForNotarization({
  submissionId: 's',
  poll: async () => {
    longPolls += 1;
    return longPolls >= Math.round(threeHours / NOTARIZE_POLICY.pollIntervalMs) ? { status: 'accepted' } : { status: 'in_progress' };
  },
  policy: NOTARIZE_POLICY, sleep: vcLong.sleep, now: vcLong.now,
});
const vcShort = virtualClock();
let shortPolls = 0;
let shortErrCode = null;
try {
  await waitForNotarization({
    submissionId: 's',
    poll: async () => { shortPolls += 1; return { status: 'in_progress' }; },
    policy: { ...NOTARIZE_POLICY, maxWaitMs: NOTARIZE_POLICY.naiveTimeoutMs },
    sleep: vcShort.sleep, now: vcShort.now,
  });
} catch (err) { shortErrCode = err.code; }
report.metrics.notarizeLongWait = {
  simulatedNotarizationMs: threeHours,
  policyMaxWaitMs: NOTARIZE_POLICY.maxWaitMs,
  ciJobTimeoutMs: NOTARIZE_POLICY.ciJobTimeoutMs,
  longWaitOutcome: longRes.status, longWaitPolls: longRes.polls,
  naiveTimeoutMs: NOTARIZE_POLICY.naiveTimeoutMs,
  naiveOutcome: shortErrCode, naivePolls: shortPolls,
};
record('long_notarization_survives_4h_policy', longRes.status === 'accepted' && longRes.polls === 180, { polls: longRes.polls });
record('naive_10min_timeout_kills_long_notarization', shortErrCode === 'notarization_timeout' && shortPolls === 11, { code: shortErrCode, polls: shortPolls });
record('ci_timeout_exceeds_gate_max_wait', NOTARIZE_POLICY.ciJobTimeoutMs > NOTARIZE_POLICY.maxWaitMs,
  { ciJobTimeoutHours: NOTARIZE_POLICY.ciJobTimeoutMs / 3600_000, maxWaitHours: NOTARIZE_POLICY.maxWaitMs / 3600_000 });

// ---- 3. 三平台流程（mock runner，无外部依赖）----
const mockRunner = async (cmd, args) => {
  if (cmd === 'xcrun' && args.includes('submit')) return { code: 0, stdout: JSON.stringify({ id: 'notary-uuid-0001' }) };
  return { code: 0, stdout: 'mock-ok' };
};
const notaryPollAccepted = async () => ({ status: 'accepted' });
const flows = {};
flows.windows = await executePlatformFlow({
  platform: 'windows', inputs: { artifact: 'app.exe', certPath: fx.path('leaf.pem') },
  environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp, runner: mockRunner,
});
flows.macos = await executePlatformFlow({
  platform: 'macos', inputs: { appOrPkg: 'App.app', artifactPkg: 'App.pkg' },
  environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp,
  runner: mockRunner, notaryPoll: notaryPollAccepted,
});
flows.linux = await executePlatformFlow({
  platform: 'linux', inputs: { artifact: 'AppImage' },
  environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp, runner: mockRunner,
});
report.metrics.platformFlows = Object.fromEntries(Object.entries(flows).map(([k, v]) => [k, {
  status: v.status, decision: v.decision, steps: v.steps.length,
  checks: v.releaseChecks, notary: v.notarySubmission ?? null,
}]));
record('all_three_platform_flows_success',
  Object.values(flows).every((f) => f.status === 'success' && f.decision === 'admit'),
  Object.fromEntries(Object.entries(flows).map(([k, v]) => [k, v.status])));

// 反例链路：预发布用自签链 → 三平台都应在第 0 道被拦
const preprodSelfSigned = await executePlatformFlow({
  platform: 'windows', inputs: { artifact: 'app.exe', certPath: 'x.pfx' },
  environment: 'preprod', chainRootFp: fx.selfRootFp, productionRootFp: fx.rootFp,
  runner: mockRunner,
});
record('preprod_self_signed_chain_blocked',
  preprodSelfSigned.status === 'aborted' && preprodSelfSigned.reason === 'chain_root_mismatch',
  { status: preprodSelfSigned.status, reason: preprodSelfSigned.reason });

// ---- 4. 重签两次一致性（跨模块端到端）----
const verifyNow = fx.leafNotAfterMs - 30 * 864e5;
const mkPkg = (tsa, issuedAt, tokenByte) => evaluateSignedPackage({
  bytes: 'same-package', key: 'k', sig: sign('same-package', 'k'), chain: fx.chainPems, now: verifyNow,
  timestamp: { token: Buffer.from([tokenByte]), tsa, issuedAt },
  trustedTsaIds: ['digicert', 'sectigo'],
});
const v1 = mkPkg('digicert', fx.leafNotAfterMs - 100 * 864e5, 1);
const v2 = mkPkg('sectigo', fx.leafNotAfterMs - 40 * 864e5, 2);
const v3 = mkPkg('digicert', fx.leafNotAfterMs - 100 * 864e5, 1); // 完全重复评估
report.metrics.doubleSignDeterminism = {
  firstDecision: v1.decision, secondDecision: v2.decision,
  reevalDeepEqual: JSON.stringify(v1) === JSON.stringify(v3),
  conclusionStableAcrossResign: JSON.stringify(stableConclusion(v1)) === JSON.stringify(stableConclusion(v2)),
};
record('resign_twice_same_conclusion',
  v1.decision === 'admit' && v2.decision === 'admit'
  && JSON.stringify(v1) === JSON.stringify(v3)
  && JSON.stringify(stableConclusion(v1)) === JSON.stringify(stableConclusion(v2)),
  report.metrics.doubleSignDeterminism);

report.allWithin20pct = report.checks.every((c) => c.ok);
console.log(JSON.stringify(report, null, 2));
if (!report.allWithin20pct) {
  console.error('BENCH FAILED: 多平台流程校准项未通过');
  process.exit(1);
}
