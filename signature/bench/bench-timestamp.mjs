// 基准 2（结论 2 校准）：时间戳故障转移的闭式耗时预算 vs 实测；失败关闭不变量。
// 用内存 mock TSA + 真实短定时器压缩参数，不依赖网络。输出 JSON；校准超 ±20% 或不变量破坏则退出 1。
// 运行：node signature/bench/bench-timestamp.mjs

import { performance } from 'node:perf_hooks';
import {
  TSA_POLICY, TimestampUnavailableError, worstCaseBudgetMs, backoffDelayMs,
  timestampWithFailover, buildTimestampRequest,
} from '../src/timestamp-policy.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { bench: 'timestamp-policy', at: new Date().toISOString(), checks: [], metrics: {} };
const record = (name, ok, detail) => { report.checks.push({ name, ok, ...detail }); if (!ok) process.exitCode = 1; };
const pctErr = (m, p) => Math.abs(m - p) / p * 100;

// ---- 1. 闭式最坏预算：3 端 × (3×8s 超时 + 1s+2s 退避) = 81s ----
const budget = worstCaseBudgetMs();
report.metrics.worstCaseBudgetMs = budget;
record('worst_case_budget_formula_81s', budget === 81_000 && budget <= TSA_POLICY.deadlineMs,
  { predicted: 81_000, measured: budget, endpoints: TSA_POLICY.endpoints.length, attemptsPerEndpoint: 3 });

// ---- 2. 故障转移路径的「公式耗时 vs 实测墙钟」±20% ----
// 压缩参数：退避基址 20ms（实际等待 20/40ms）；每次 mock 请求固定模拟 L=15ms 延迟。
// 路径：主 TSA 前两次失败（3 次请求里的前 2 次）→ 第 3 次成功。
const L = 15;
const compressedPolicy = {
  ...TSA_POLICY,
  endpoints: TSA_POLICY.endpoints.slice(0, 2),
  backoffBaseMs: 20,
  deadlineMs: 60_000,
};
let digicertFails = 2;
const calls = [];
const request = async (endpoint) => {
  calls.push(endpoint.id);
  await sleep(L); // 模拟 TSA 往返
  if (endpoint.id === 'digicert' && digicertFails > 0) {
    digicertFails -= 1;
    throw new Error('503');
  }
  return { token: Buffer.from([0x30, 0x05]), tsa: endpoint.id, issuedAt: 1_700_000_000_000 };
};

const predictedElapsed = 3 * L + backoffDelayMs(0, compressedPolicy) + backoffDelayMs(1, compressedPolicy);
const t0 = performance.now();
const ok = await timestampWithFailover({ imprint: Buffer.alloc(32, 7), policy: compressedPolicy, request });
const measuredElapsed = performance.now() - t0;
const errPct = pctErr(measuredElapsed, predictedElapsed);
report.metrics.failoverPath = {
  path: 'primary fails twice then succeeds on 3rd attempt',
  predictedElapsedMs: predictedElapsed,
  measuredElapsedMs: Number(measuredElapsed.toFixed(1)),
  calibrationErrorPct: Number(errPct.toFixed(2)),
  tsaUsed: ok.tsa, attemptsRecorded: ok.attempts.length, calls: calls.length,
};
record('failover_elapsed_within_20pct', errPct <= 20 && ok.tsa === 'digicert' && calls.length === 3,
  { predicted: predictedElapsed, measured: Number(measuredElapsed.toFixed(1)), errorPct: Number(errPct.toFixed(2)), limitPct: 20 });

// ---- 3. 失败关闭：所有 TSA 不可用 → 拒绝且 9 次尝试，调用方拿不到时间戳 ----
const failRequest = async () => { throw new Error('tsa down'); };
const t1 = performance.now();
let caught = null;
try {
  await timestampWithFailover({
    imprint: 'aa'.repeat(32),
    policy: TSA_POLICY,
    request: failRequest,
    sleep: async () => {}, // 仿真里跳过退避等待，只验证策略判定与尝试次数
  });
} catch (err) {
  caught = err;
}
const failFastMs = performance.now() - t1;
report.metrics.allTsaDown = {
  errorCode: caught?.code,
  attemptCount: caught?.attempts?.length,
  wallMsWithInstantBackoff: Number(failFastMs.toFixed(1)),
  unsignedReleaseAllowed: false,
};
record('all_tsa_down_aborts_fail_closed',
  caught instanceof TimestampUnavailableError && caught.code === 'tsa_unavailable' && caught.attempts.length === 9,
  { errorCode: caught?.code, attempts: caught?.attempts?.length });

// ---- 4. DER 请求确定性 ----
const reqA = buildTimestampRequest(Buffer.alloc(32, 0xCD));
const reqB = buildTimestampRequest(Buffer.alloc(32, 0xCD));
record('timestamp_request_deterministic', reqA.equals(reqB) && reqA[0] === 0x30, { bytes: reqA.length });

report.allWithin20pct = report.checks.every((c) => c.ok);
console.log(JSON.stringify(report, null, 2));
if (!report.allWithin20pct) {
  console.error('BENCH FAILED: 时间戳校准项未通过');
  process.exit(1);
}
