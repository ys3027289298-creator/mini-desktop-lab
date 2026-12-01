// 单实例转发通道延迟基准：
//   uds-warm      Unix domain socket（= Windows 命名管道 \\.\pipe 的同一个 net path API），长连接 ping-pong
//   tcp-warm      127.0.0.1 TCP 本地 socket，长连接 ping-pong
//   fifo-warm     POSIX 命名管道（双 FIFO + 独立子进程），ping-pong
//   uds-cold/tcp-cold  每次新建连接（第二实例一次性转发的真实形态）
//   shipped-forward    出厂 ipc/src/single-instance.mjs 的 JSON 行协议 + 新连接
//   spawn-forward      真实拉起第二个 node 进程走 --client 转发的端到端墙钟（含 Node 启动）
//
// 用法：
//   node bench/channel-bench.mjs                 跑全部并写 artifacts/channel-bench.json
//   node bench/channel-bench.mjs --fifo-server <req> <res>   内部子进程模式
//   node bench/channel-bench.mjs --client <path> [args...]   内部第二实例模式

import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { mkdtempSync, rmSync, createReadStream, createWriteStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeFile, mkdir } from 'node:fs/promises'
import { startPrimary, forwardToPrimary, tempChannelPath } from '../ipc/src/single-instance.mjs'

const SELF = fileURLToPath(import.meta.url)
const __dirname = path.dirname(SELF)
const MODE = process.argv[2]

const stats = (samples) => {
  const a = [...samples].sort((x, y) => x - y)
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))]
  const sum = a.reduce((s, x) => s + x, 0)
  return {
    n: a.length,
    minUs: +(a[0] * 1000).toFixed(1),
    medianUs: +(q(0.5) * 1000).toFixed(1),
    p95Us: +(q(0.95) * 1000).toFixed(1),
    meanUs: +(sum / a.length * 1000).toFixed(1),
  }
}
// 输入已经是 stats() 输出的微秒值，这里只取跨轮中位数，不再做单位换算
const medianUs = (arr) => {
  const a = arr.filter((x) => x != null).sort((x, y) => x - y)
  if (!a.length) return null
  return +a[Math.floor(a.length / 2)].toFixed(1)
}

const once = (emitter, event) => new Promise((resolve, reject) => {
  emitter.once(event, resolve)
  emitter.once('error', reject)
})
const onceOpen = (stream) => new Promise((resolve, reject) => {
  stream.once('open', resolve)
  stream.once('error', reject)
})

// ---------- 子进程模式：FIFO 服务端 ----------
async function runFifoServer(reqPath, resPath) {
  const req = createReadStream(reqPath)
  const res = createWriteStream(resPath)
  await Promise.all([onceOpen(req), onceOpen(res)])
  const rl = createInterface({ input: req })
  rl.on('line', () => { res.write('pong\n') })
  process.stdout.write('ready\n')
  // 由父进程 kill；挂住事件循环
  setInterval(() => {}, 1 << 30)
}

// ---------- 子进程模式：第二实例客户端 ----------
async function runClient(channelPath, args) {
  const ack = await forwardToPrimary(channelPath, { argv: args, cwd: process.cwd() }, { timeoutMs: 3000 })
  process.stdout.write(JSON.stringify(ack) + '\n')
  process.exit(ack.ok ? 0 : 1)
}

// ---------- 原始 ping-pong 基准 ----------
function createPingServer(listenOpts) {
  const server = net.createServer((sock) => {
    sock.on('data', () => sock.write('pong\n'))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(listenOpts, () => resolve(server))
  })
}

async function warmRound(connectOpts, { n = 8000, warmup = 1500 } = {}) {
  const client = net.connect(connectOpts)
  await once(client, 'connect')
  let buf = Buffer.alloc(0)
  const waitLine = () => new Promise((resolve) => {
    const onData = (d) => {
      buf = Buffer.concat([buf, d])
      const i = buf.indexOf(0x0a)
      if (i >= 0) {
        buf = buf.subarray(i + 1)
        client.off('data', onData)
        resolve()
      }
    }
    client.on('data', onData)
  })
  for (let i = 0; i < warmup; i++) { client.write('ping\n'); await waitLine() }
  const samples = []
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    client.write('ping\n')
    await waitLine()
    samples.push(performance.now() - t0)
  }
  client.end()
  await once(client, 'close').catch(() => {})
  return stats(samples)
}

async function coldRound(connectOpts, { n = 1500, warmup = 100 } = {}) {
  const one = () => new Promise((resolve, reject) => {
    const t0 = performance.now()
    const sock = net.connect(connectOpts)
    let buf = Buffer.alloc(0)
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('cold timeout')) }, 3000)
    sock.on('connect', () => sock.write('ping\n'))
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d])
      if (buf.indexOf(0x0a) >= 0) {
        clearTimeout(timer)
        const dt = performance.now() - t0
        sock.destroy()
        resolve(dt)
      }
    })
    sock.on('error', (err) => { clearTimeout(timer); reject(err) })
  })
  for (let i = 0; i < warmup; i++) await one()
  const samples = []
  for (let i = 0; i < n; i++) samples.push(await one())
  return stats(samples)
}

async function fifoWarmRound({ n = 3000, warmup = 800 } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mdb-fifo-'))
  const req = path.join(dir, 'req.fifo')
  const res = path.join(dir, 'res.fifo')
  execFileSync('mkfifo', [req, res])
  const child = spawn(process.execPath, [SELF, '--fifo-server', req, res], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, UV_THREADPOOL_SIZE: '16' },
  })
  let childErr = ''
  child.stderr.on('data', (d) => { childErr += d.toString() })
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fifo server ready timeout: ' + childErr)), 12000)
    child.stdout.on('data', (d) => {
      if (d.toString().includes('ready')) { clearTimeout(timer); resolve() }
    })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('fifo server exited ' + code + ' ' + childErr)) })
  })
  // 父进程先打开两端，与子进程的阻塞 open 配对
  const resReader = createReadStream(res)
  const reqWriter = createWriteStream(req)
  await Promise.all([onceOpen(resReader), onceOpen(reqWriter)])
  await ready
  const rl = createInterface({ input: resReader })
  const waitLine = () => new Promise((resolve) => rl.once('line', resolve))
  for (let i = 0; i < warmup; i++) { reqWriter.write('ping\n'); await waitLine() }
  const samples = []
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    reqWriter.write('ping\n')
    await waitLine()
    samples.push(performance.now() - t0)
  }
  child.kill('SIGKILL')
  await new Promise((r) => child.on('exit', r))
  rl.close(); reqWriter.end(); resReader.destroy()
  rmSync(dir, { recursive: true, force: true })
  return stats(samples)
}

async function shippedForwardRound({ n = 1500, warmup = 200 } = {}) {
  const p = tempChannelPath('bench-forward')
  let received = 0
  const primary = await startPrimary({ channelPath: p, onForward: () => { received++ } })
  const payload = {
    argv: ['--open', '/home/ys/Documents/季度报告-final.pdf', '--size=1200x800', '--verbose', '--', 'a.txt', 'b.txt', 'c.txt'],
    cwd: process.cwd(),
  }
  for (let i = 0; i < warmup; i++) await forwardToPrimary(p, payload)
  const samples = []
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    const ack = await forwardToPrimary(p, payload)
    if (!ack.ok) throw new Error('forward ack not ok: ' + JSON.stringify(ack))
    samples.push(performance.now() - t0)
  }
  await primary.close()
  try { rmSync(p, { force: true }) } catch { /* ignore */ }
  return { ...stats(samples), received }
}

function spawnClientOnce(p, args) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now()
    // 必须用异步 spawn：spawnSync 会阻塞本进程事件循环，
    // 导致同进程里的主实例服务端无法处理子进程连接（真实场景主实例是独立进程）。
    const child = spawn(process.execPath, [SELF, '--client', p, ...args], { encoding: 'utf8' })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('spawn client timeout')) }, 10000)
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ ms: performance.now() - t0, code, signal, stdout, stderr })
    })
  })
}

async function spawnForwardBench({ n = 15 } = {}) {
  const p = tempChannelPath('bench-spawn')
  const primary = await startPrimary({ channelPath: p, onForward: () => {} })
  const samples = []
  let lastAck = null
  for (let i = 0; i < n; i++) {
    const r = await spawnClientOnce(p, ['--open', 'spawn-test.txt'])
    if (r.code !== 0) {
      throw new Error(`client spawn failed code=${r.code} signal=${r.signal} stderr=${r.stderr} stdout=${r.stdout}`)
    }
    samples.push(r.ms)
    lastAck = r.stdout.trim()
  }
  await primary.close()
  try { rmSync(p, { force: true }) } catch { /* ignore */ }
  // stats 入参为毫秒（performance.now 差值），输出字段为微秒；
  // 因此 spawn.medianUs / 1000 即端到端中位数毫秒。
  return { ...stats(samples), lastAck }
}

async function runRound(round) {
  const out = { round }
  // UDS（path）
  const udsPath = tempChannelPath('bench-uds')
  const udsServer = await createPingServer(udsPath)
  out.udsWarm = await warmRound({ path: udsPath })
  out.udsCold = await coldRound({ path: udsPath })
  await new Promise((r) => udsServer.close(r))
  rmSync(udsPath, { force: true })

  // TCP loopback（端口由内核分配）
  const tcpServer = await createPingServer({ host: '127.0.0.1', port: 0 })
  const port = tcpServer.address().port
  out.tcpWarm = await warmRound({ host: '127.0.0.1', port })
  out.tcpCold = await coldRound({ host: '127.0.0.1', port })
  await new Promise((r) => tcpServer.close(r))

  // FIFO 命名管道（可能在受限环境失败 → 记录 skipped）
  try {
    out.fifoWarm = await fifoWarmRound()
  } catch (err) {
    out.fifoWarm = { skipped: true, error: String(err?.message ?? err) }
  }

  // 出厂转发器（UDS + JSON 行协议 + 每调用新连接）
  out.shippedForwardCold = await shippedForwardRound()
  return out
}

async function main() {
  const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3)
  const rounds = []
  for (let i = 1; i <= ROUNDS; i++) {
    console.log(`--- channel benchmark round ${i}/${ROUNDS} ---`)
    const r = await runRound(i)
    rounds.push(r)
    const line = (k) => (r[k]?.medianUs != null ? `${r[k].medianUs} µs (p95 ${r[k].p95Us})` : JSON.stringify(r[k]))
    console.log(`  uds-warm ${line('udsWarm')}`)
    console.log(`  tcp-warm ${line('tcpWarm')}`)
    console.log(`  fifo-warm ${line('fifoWarm')}`)
    console.log(`  uds-cold ${line('udsCold')}`)
    console.log(`  tcp-cold ${line('tcpCold')}`)
    console.log(`  shipped-forward ${line('shippedForwardCold')}`)
  }
  const spawn = await spawnForwardBench()
  console.log(`  spawn-forward 端到端 ${spawn.medianUs / 1000} ms median (p95 ${spawn.p95Us / 1000} ms)`)

  const med = (key) => medianUs(rounds.map((r) => r[key].medianUs))
  const summary = {
    udsWarmMedianUs: med('udsWarm'),
    tcpWarmMedianUs: med('tcpWarm'),
    fifoWarmMedianUs: med('fifoWarm'),
    udsColdMedianUs: med('udsCold'),
    tcpColdMedianUs: med('tcpCold'),
    shippedForwardMedianUs: med('shippedForwardCold'),
    spawnForwardMedianMs: +(spawn.medianUs / 1000).toFixed(2),
    tcpWarmOverUds: +(med('tcpWarm') / med('udsWarm')).toFixed(2),
    fifoWarmOverUds: rounds.every((r) => r.fifoWarm?.medianUs != null) ? +(med('fifoWarm') / med('udsWarm')).toFixed(2) : null,
    tcpColdOverUds: +(med('tcpCold') / med('udsCold')).toFixed(2),
  }

  const result = {
    meta: {
      at: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      kernel: os.release(),
      osVersion: os.version(),
      cpu: os.cpus()[0]?.model,
      cpuCount: os.cpus().length,
      rounds: ROUNDS,
      methodology: '每轮顺序 ping-pong 串行测量；warm=长连接复用；cold=每次新建连接到收到首行响应；单位微秒；spawn=spawnSync 拉起 node 子进程墙钟',
    },
    rounds,
    spawnForward: spawn,
    summary,
  }
  await mkdir(path.join(__dirname, '..', 'artifacts'), { recursive: true })
  const outPath = process.env.BENCH_OUT
    ? path.resolve(process.env.BENCH_OUT)
    : path.join(__dirname, '..', 'artifacts', 'channel-bench.json')
  await writeFile(outPath, JSON.stringify(result, null, 2) + '\n')

  console.log('\n=== 通道延迟汇总（各轮中位数的中位数）===')
  console.log(`  UDS/命名管道  warm RTT : ${summary.udsWarmMedianUs} µs`)
  console.log(`  TCP loopback  warm RTT : ${summary.tcpWarmMedianUs} µs  (${summary.tcpWarmOverUds}× UDS)`)
  if (summary.fifoWarmMedianUs != null) console.log(`  FIFO 命名管道 warm RTT : ${summary.fifoWarmMedianUs} µs  (${summary.fifoWarmOverUds}× UDS)`)
  console.log(`  UDS cold(新连接)       : ${summary.udsColdMedianUs} µs`)
  console.log(`  TCP cold(新连接)        : ${summary.tcpColdMedianUs} µs  (${summary.tcpColdOverUds}× UDS)`)
  console.log(`  出厂转发器 JSON 单消息 : ${summary.shippedForwardMedianUs} µs`)
  console.log(`  真实第二实例进程端到端  : ${summary.spawnForwardMedianMs} ms（含 Node 启动）`)
  console.log(`JSON 已写入 ${outPath}\n`)
}

if (MODE === '--fifo-server') {
  runFifoServer(process.argv[3], process.argv[4]).catch((err) => { console.error(err); process.exit(1) })
} else if (MODE === '--client') {
  runClient(process.argv[3], process.argv.slice(4)).catch((err) => { console.error(err); process.exit(1) })
} else {
  main().catch((err) => { console.error(err); process.exit(1) })
}
