
// 基准 3：单队列+优先级 vs 按通道多队列，按「队头阻塞时长 / 实现复杂度」排序
// 四个场景：跨通道 HOL、全饱和、持续慢流压力、同通道对照（FIFO 下两实现应一致）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequestQueue } from '../src/queue.mjs';

const C = 4;
const SLOW = 'slow';
const L = 100; // 慢请求占用时长 ms
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function gate(ms) {
  let open;
  const p = new Promise((res) => { open = () => setTimeout(res, ms); });
  return { p, open };
}

// 场景 1：1 个慢请求在前，8 个快请求紧随其后，测快请求全部完成的耗时
async function crossChannelHOL(mode) {
  const q = createRequestQueue(mode, { concurrency: C, slowChannels: [SLOW] });
  const g = gate(L);
  const slow = q.enqueue(SLOW, () => g.p); // 保留句柄，destroy 时其拒绝才有人接
  await Promise.resolve();
  const t0 = performance.now();
  const fast = [];
  for (let i = 0; i < 8; i++) fast.push(q.enqueue('fast:' + i, async () => 1));
  await Promise.all(fast);
  const elapsed = performance.now() - t0;
  g.open();
  await Promise.allSettled([slow]);
  await q.destroy();
  return elapsed;
}

// 场景 2：C 个慢请求先占满全部槽位，快请求等槽位释放；测首个快请求完成耗时
async function saturationHOL(mode) {
  const q = createRequestQueue(mode, { concurrency: C, slowChannels: [SLOW] });
  const gates = [];
  const slows = [];
  for (let i = 0; i < C; i++) {
    const g = gate(L);
    gates.push(g);
    slows.push(q.enqueue(SLOW, () => g.p));
  }
  await Promise.resolve();
  const t0 = performance.now();
  const firstFast = q.enqueue('fast:0', async () => 1);
  for (const g of gates) g.open(); // L ms 后才统一放槽
  await firstFast;
  const elapsed = performance.now() - t0;
  await Promise.allSettled(slows);
  await q.destroy();
  return elapsed;
}

// 场景 3：慢流持续灌入，测快请求平均完成延迟（优先级保护是否生效）
async function slowStreamPressure(mode) {
  const q = createRequestQueue(mode, { concurrency: C, slowChannels: [SLOW] });
  const WINDOW = 300;
  const stopAt = performance.now() + WINDOW;
  const inflight = [];
  const slowTimer = setInterval(() => {
    const p = q.enqueue(SLOW, () => sleep(40));
    inflight.push(p);
    p.catch(() => {}); // destroy 时仍在途的慢请求会被统一拒绝
  }, 10);
  const samples = [];
  async function fastLoop() {
    while (performance.now() < stopAt) {
      const t = performance.now();
      await q.enqueue('fast:tick', async () => 1);
      samples.push(performance.now() - t);
    }
  }
  await fastLoop();
  clearInterval(slowTimer);
  await q.destroy();
  const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
  return { avgFastLatencyMs: avg, fastCompleted: samples.length };
}

// 场景 4（对照）：同通道两个请求，前者慢——FIFO 语义下两实现必须一致
async function sameLaneControl(mode) {
  const q = createRequestQueue(mode, { concurrency: C, slowChannels: [SLOW] });
  const g = gate(L);
  const first = q.enqueue('same', () => g.p);
  await Promise.resolve();
  const t0 = performance.now();
  const second = q.enqueue('same', async () => 1);
  g.open();
  await second;
  const elapsed = performance.now() - t0;
  await Promise.allSettled([first]);
  await q.destroy();
  return elapsed;
}

// 实现复杂度：两个工厂各自的有效代码行（去空行/纯注释行）
function complexityLOC() {
  const src = readFileSync(fileURLToPath(new URL('../src/queue.mjs', import.meta.url)), 'utf8');
  const block = (name) => {
    const start = src.indexOf('export function ' + name);
    const end = src.indexOf('\n}\n', start) + 2;
    return src.slice(start, end).split('\n')
      .filter((line) => line.trim() && !line.trim().startsWith('//')).length;
  };
  return { priority: block('createPriorityQueue'), channels: block('createChannelQueue') };
}

const modes = ['priority', 'channels'];
const results = {};
for (const mode of modes) {
  results[mode] = {
    crossChannelHOLms: Number((await crossChannelHOL(mode)).toFixed(2)),
    saturationHOLms: Number((await saturationHOL(mode)).toFixed(2)),
    slowStream: await slowStreamPressure(mode),
    sameLaneControlMs: Number((await sameLaneControl(mode)).toFixed(2)),
  };
}
const complexity = complexityLOC();
for (const mode of modes) {
  const r = results[mode];
  const meanHOL = (r.crossChannelHOLms + r.saturationHOLms + r.slowStream.avgFastLatencyMs) / 3;
  r.complexityLOC = complexity[mode];
  r.holPerComplexity = Number((meanHOL / complexity[mode]).toFixed(3)); // 排序指标，越小越优
}
const ranking = modes.sort((a, b) => results[a].holPerComplexity - results[b].holPerComplexity);
console.log(JSON.stringify({ metric: 'headOfLineBlocking', concurrency: C, results, ranking }, null, 2));
