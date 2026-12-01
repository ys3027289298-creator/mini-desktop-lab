// IPC 转交开销标定：T(S) = C + S/B
// 用 MessageChannel 的结构化克隆 + 队列跳转代理 Electron IPC 的单跳成本。
// 同进程代理的固定成本 C 偏小（无跨进程管道），但带宽 B 可用于校准；
// 真实 Electron 的校准方法见文末，拿到实测 C/B 后替换 transfer-policy.mjs 的默认参数。
import { performance } from 'node:perf_hooks';

const { port1, port2 } = new MessageChannel();
port2.onmessage = (e) => port2.postMessage(e.data); // 回声：一次 RTT = 两跳

function roundtrip(payload) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    port1.onmessage = () => resolve(performance.now() - t0);
    port1.postMessage(payload);
  });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

async function rttSamples(size, iterations, warmup = 5) {
  const buf = new ArrayBuffer(size);
  for (let i = 0; i < warmup; i++) await roundtrip(buf);
  const out = [];
  for (let i = 0; i < iterations; i++) out.push(await roundtrip(buf));
  return out;
}

// C：0 字节小消息直测单跳固定成本（100 次取中位数，半 RTT 为一跳）
const tinyRtt = median(await rttSamples(0, 100, 20));
const C = Math.max(tinyRtt / 2, 1e-6); // 下限 1ns，避免分辨率不足导致除零

// 全尺寸扫描，观察线性区间与大尺寸退化
const sizes = [1024, 16 * 1024, 64 * 1024, 256 * 1024, 1024 ** 2, 4 * 1024 ** 2, 16 * 1024 ** 2, 64 * 1024 ** 2];
const rows = [];
for (const s of sizes) {
  const hopMs = median(await rttSamples(s, 30)) / 2;
  rows.push({ size: s, hopMs });
}

// B：中尺寸段（64KB~4MB，切换阈值所在区间）逐点估计 B_i = S/(T-C)，取中位数
const band = rows.filter((r) => r.size >= 64 * 1024 && r.size <= 4 * 1024 ** 2);
const B = median(band.map((r) => r.size / Math.max(r.hopMs - C, 1e-6)));

// 大尺寸段带宽（只用于说明退化，不参与阈值）
const big = rows.filter((r) => r.size >= 16 * 1024 ** 2);
const bigB = median(big.map((r) => r.size / Math.max(r.hopMs - C, 1e-6)));

const Sstar = C * B;

console.log('size(bytes)\thop(ms)\tB_i(MB/s)');
for (const r of rows) console.log(`${r.size}\t${r.hopMs.toFixed(4)}\t${(r.size / Math.max(r.hopMs - C, 1e-6) / 1024).toFixed(0)}`);
console.log('---');
console.log(`[同进程代理实测]`);
console.log(`C 固定成本(0B 直测)   = ${C.toFixed(5)} ms`);
console.log(`B 带宽(中段中位数)    = ${B.toFixed(0)} bytes/ms (${(B / 1024).toFixed(1)} MB/s)`);
console.log(`B 大尺寸段(>=16MB)    = ${bigB.toFixed(0)} bytes/ms (${(bigB / 1024).toFixed(1)} MB/s)  ← GC/拷贝导致退化`);
console.log(`S* = C*B              = ${Sstar.toFixed(0)} bytes (${(Sstar / 1024).toFixed(2)} KB)  ← 代理 C 偏小，阈值仅作方法演示`);
console.log('---');
// 校准后的工程估值：跨进程管道让 C 上升两个量级、B 约为代理的 0.5~0.7 倍
const Cc = 0.3; // ms，Electron IPC 典型固定开销，需在目标机器实测替换
const Bc = B * 0.6; // bytes/ms
console.log(`[Electron 校准估值，待实测替换]`);
console.log(`C_cal = ${Cc} ms, B_cal = ${Bc.toFixed(0)} bytes/ms (${(Bc / 1024).toFixed(1)} MB/s)`);
console.log(`S*_cal = C_cal*B_cal   = ${(Cc * Bc).toFixed(0)} bytes (${(Cc * Bc / 1024).toFixed(0)} KB)`);
console.log(`1GB 文件: 传内容 ${(Cc + 1e9 / Bc).toFixed(0)} ms vs 传句柄(512B) ${(Cc + 512 / Bc).toFixed(3)} ms`);
port1.close();
port2.close();

/*
在真实 Electron 中校准：
1. preload 经 ipcRenderer 向主进程发与本脚本相同的 0B / 64KB..4MB 用例，主进程回声；
2. 用同样的中位数方法重算 C、B（跨进程管道通常 C≈0.1~0.5ms、B≈代理值的 0.5~0.7 倍）；
3. 把 C/B 填入 transfer-policy.mjs 的默认参数或运行时配置，阈值 S* 自动更新；
4. 每次发版在 CI 的目标 OS 上重跑，保证估计误差落在 ±20% 内。
*/
