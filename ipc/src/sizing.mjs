
// 三个要落地的数：并发上限、泄漏量上界、前缀层数
// 每个数都给闭式公式 + 一个实测校准入口，实测值与公式值的偏差必须落在 ±20% 内。

import { choosePrefixDepth } from './policy.mjs';

// 1) 并发上限 = 内存预算 / 单请求峰值占用，再夹到 [1, hardCap]
// safety 留给 V8 堆外内存与框架自身占用，默认 0.8
export function concurrencyLimit({ memoryBudgetBytes, peakPerRequestBytes, safety = 0.8, hardCap = 256 } = {}) {
  if (!(memoryBudgetBytes > 0) || !(peakPerRequestBytes > 0)) {
    throw new Error('内存预算与单请求峰值必须为正数');
  }
  const raw = Math.floor((memoryBudgetBytes * safety) / peakPerRequestBytes);
  return Math.max(1, Math.min(hardCap, raw));
}

// 2) 泄漏量上界（只靠超时兜底、不做销毁清理时）
// 最坏挂起回调数 = 超时时长 × 每秒请求数；销毁清理把这个窗口直接归零
export function leakBound({ timeoutMs, requestsPerSecond } = {}) {
  if (timeoutMs < 0 || requestsPerSecond < 0) throw new Error('参数必须非负');
  return (timeoutMs / 1000) * requestsPerSecond;
}

// 3) 前缀层数：由「越权最大影响」反推最浅可行前缀，薄封装 policy 层实现
export const prefixDepth = choosePrefixDepth;

// 堆驻留载荷：IPC 经结构化克隆后落在 V8 堆上的是对象图而非 Buffer（Buffer 走堆外，heapUsed 测不到）
// 用 SMI 数组近似，大小约等于 payloadBytes，且在测量期间保持存活
export function makeHeapPayload(payloadBytes) {
  return { bytes: new Array(payloadBytes).fill(7) };
}

// 实测单请求峰值占用：让 concurrency 份载荷同时存活，采样堆增量后均摊
// 需要 --expose-gc；基准脚本会以子进程方式自重启带上该 flag
export function measurePeakPerRequest({ concurrency, payloadBytes, gc = global.gc } = {}) {
  if (typeof gc !== 'function') throw new Error('需要 --expose-gc');
  if (!(concurrency >= 1) || !(payloadBytes > 0)) throw new Error('参数非法');
  gc();
  const base = process.memoryUsage().heapUsed;
  const held = [];
  for (let i = 0; i < concurrency; i++) held.push(makeHeapPayload(payloadBytes));
  const peak = process.memoryUsage().heapUsed; // 全部在途时即稳态峰值
  held.length = 0;
  gc();
  return (peak - base) / concurrency;
}

// 实测通过真实队列路径的单请求峰值：N 个 job 同时在途、各自持有载荷
export async function measureQueuePeakPerRequest(createQueue, { concurrency, payloadBytes, gc = global.gc } = {}) {
  if (typeof gc !== 'function') throw new Error('需要 --expose-gc');
  gc();
  const base = process.memoryUsage().heapUsed;
  const q = createQueue({ concurrency });
  const gates = [];
  const jobs = [];
  for (let i = 0; i < concurrency; i++) {
    let open;
    const gate = new Promise((res) => { open = res; });
    gates.push(open);
    const payload = makeHeapPayload(payloadBytes);
    jobs.push(q.enqueue('bench:' + i, () => gate.then(() => payload.bytes.length)));
  }
  await new Promise((res) => setImmediate(res)); // 等 pump 把全部 job 推到 in-flight
  const peak = process.memoryUsage().heapUsed;
  for (const open of gates) open();
  await Promise.all(jobs);
  q.destroy();
  gc();
  return (peak - base) / concurrency;
}
