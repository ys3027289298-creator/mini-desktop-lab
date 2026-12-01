
// 基准 2：泄漏量上界 = 超时时长 × 每秒请求数
// 四段验证：实测 RPS -> 公式给上界 -> 按同一节拍定速发送、阻塞窗口内实证挂起数 -> destroy 立即归零
process.on('unhandledRejection', (err) => {
  process.stdout.write('!!! UNHANDLED: ' + (err?.message ?? err) + '\n');
});
import { createQueuedIPC } from '../src/queued-ipc.mjs';
import { leakBound } from '../src/sizing.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONCURRENCY = 16;
const TIMEOUT_MS = 500;  // 用比默认值大的超时，降低定时器抖动对 ±20% 带的影响
const RPS_WINDOW_MS = 1000;
const BLOCK_MS = TIMEOUT_MS;
const TICK_MS = 10;      // 发送节拍；setInterval 最小 ~1ms，取 10ms 让实测速率稳定可复现

// 定速发送器：每个节拍发 BATCH 个请求，BATCH 由实测 RPS 标定，发送端背压不影响到达节奏
function startRateSender(ipc, channel, tickMs, batch, durationMs) {
  const pending = new Set();
  const interval = setInterval(() => {
    for (let i = 0; i < batch; i++) {
      const p = ipc.invoke(channel);
      pending.add(p);
      // 拒绝处理在同一同步拍挂到原始 promise：destroy 与后续 tick 之间存在无主窗口
      p.then(() => pending.delete(p), () => pending.delete(p));
    }
  }, tickMs);
  const stopTimer = setTimeout(() => clearInterval(interval), durationMs);
  return {
    pending,
    stop: () => { clearTimeout(stopTimer); clearInterval(interval); },
  };
}

// 第一段：实测可持续 RPS——用与阻塞段完全相同的节拍+批量，保证口径一致
const TARGET_RPS = 20000;
const BATCH = Math.round(TARGET_RPS * (TICK_MS / 1000)); // 每拍批量，节拍由 setInterval 保证
const ipc = createQueuedIPC({ concurrency: CONCURRENCY, timeoutMs: TIMEOUT_MS });
ipc.handle('fast', async () => 1);
let rps;
{
  const sender = startRateSender(ipc, 'fast', TICK_MS, BATCH, RPS_WINDOW_MS);
  const t0 = performance.now();
  await sleep(RPS_WINDOW_MS + TICK_MS * 2); // 多等两拍，保证窗口内最后一拍已发出
  const elapsedSec = (performance.now() - t0) / 1000;
  sender.stop();
  await sleep(50); // 等最后一拍的在途请求结清
  const ticks = Math.round(RPS_WINDOW_MS / TICK_MS);
  rps = (ticks * BATCH) / elapsedSec; // 实测口径：实际发出的请求数 / 实际耗时
  await ipc.destroy();
}

// 第二段：公式上界
const bound = leakBound({ timeoutMs: TIMEOUT_MS, requestsPerSecond: rps });

// 第三段：阻塞实证。按同一节拍定速发往永不完成的处理函数，窗口结束时统计仍挂起的回调
const blocked = createQueuedIPC({ concurrency: CONCURRENCY, timeoutMs: TIMEOUT_MS * 10 });
blocked.handle('stall', () => new Promise(() => {})); // 永不完成，只能靠超时/销毁
{
  const batch = Math.round(rps * (TICK_MS / 1000));
  const sender = startRateSender(blocked, 'stall', TICK_MS, batch, BLOCK_MS);
  await sleep(BLOCK_MS + TICK_MS * 2); // 多等两个节拍，保证最后一拍已入队
  sender.stop();                        // 先彻底关发送器，杜绝 destroy 后还有 tick 产生新拒绝
  const observedHanging = sender.pending.size;
  const boundErrorPct = ((observedHanging - bound) / bound) * 100;

  // 第四段：销毁清理——不等超时，全部回调立刻拒绝，挂起数归零
  await blocked.destroy(new Error('window closed'));
  await Promise.allSettled(sender.pending);
  const afterDestroy = sender.pending.size;

  console.log(JSON.stringify({
    metric: 'leakBound',
    inputs: { timeoutMs: TIMEOUT_MS, blockWindowMs: BLOCK_MS, concurrency: CONCURRENCY, tickMs: TICK_MS, batch },
    measuredRps: Math.round(rps),
    predictedBound: Number(bound.toFixed(1)),
    observedHanging,
    boundErrorPct: Number(boundErrorPct.toFixed(2)),
    within20pct: Math.abs(boundErrorPct) <= 20, // 定速发送下实证值应紧贴公式
    afterDestroyPending: afterDestroy,
    destroyClearsAll: afterDestroy === 0,
  }, null, 2));
}
