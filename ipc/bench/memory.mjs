
// 基准 1：实测单请求峰值占用 -> 推并发上限 -> 按预测上限真实跑一轮，端到端核对误差
// 需 --expose-gc，未带 flag 时以子进程自重启
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { concurrencyLimit, measurePeakPerRequest, measureQueuePeakPerRequest } from '../src/sizing.mjs';
import { createRequestQueue } from '../src/queue.mjs';

const PAYLOAD_BYTES = 32 * 1024;     // 代表性请求：32 K 个字段的结构化克隆对象图
const BUDGET_BYTES = 32 * 1024 * 1024; // 队列可用堆预算 32 MiB
const SAFETY = 0.8;
const PROBE = 8;                   // 小并发探针测单请求峰值

if (typeof global.gc !== 'function') {
  const r = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const peakPerRequest = measurePeakPerRequest({ concurrency: PROBE, payloadBytes: PAYLOAD_BYTES });
const limit = concurrencyLimit({
  memoryBudgetBytes: BUDGET_BYTES,
  peakPerRequestBytes: peakPerRequest,
  safety: SAFETY,
});

// 端到端核对：在真实队列里按预测上限开满，实测总堆增量是否落在预算安全线的 ±20% 内
const queuePeakPerRequest = await measureQueuePeakPerRequest(
  (opts) => createRequestQueue('priority', opts),
  { concurrency: limit, payloadBytes: PAYLOAD_BYTES },
);
const measuredTotal = queuePeakPerRequest * limit;
const targetTotal = BUDGET_BYTES * SAFETY;
const errorPct = ((measuredTotal - targetTotal) / targetTotal) * 100;

const report = {
  metric: 'concurrencyLimit',
  inputs: { payloadBytes: PAYLOAD_BYTES, budgetBytes: BUDGET_BYTES, safety: SAFETY, probeConcurrency: PROBE },
  measuredPeakPerRequestBytes: Math.round(peakPerRequest),
  predictedLimit: limit,
  endToEnd: {
    measuredTotalBytes: Math.round(measuredTotal),
    targetTotalBytes: Math.round(targetTotal),
    errorPct: Number(errorPct.toFixed(2)),
    within20pct: Math.abs(errorPct) <= 20,
  },
};
console.log(JSON.stringify(report, null, 2));
