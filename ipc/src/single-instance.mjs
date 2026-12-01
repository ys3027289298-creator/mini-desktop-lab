
// 单实例：第二个实例把命令行参数转发给第一个实例。
//
// 通道选择（结论见 bench/channel-bench.mjs 的实测）：
//   Windows  → 命名管道 \\.\pipe\<app>（Node net 以 path 连接）
//   POSIX    → Unix domain socket <dir>/<app>.sock（同一个 net path API）
// 不选 127.0.0.1 TCP：要占端口、可能触发防火墙、有 TCP 协议栈开销，
// 且路径名本身就是单实例锁（崩溃残留可通过连接探测清理）。
//
// 线协议：每条消息一行 JSON（\n 分隔），payload 形如
//   { type:'forward', argv: string[], cwd?: string }
// 主实例回一行 { ok:true } 或 { ok:false, reason }。

import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { unlink } from 'node:fs/promises'

export const MAX_MESSAGE_BYTES = 1 << 20 // 1 MiB，参数转发绰绰有余

// 跨平台通道地址：Windows 走命名管道，其它走 UDS 路径
export function defaultChannelPath(appName, { socketDir } = {}) {
  const safe = String(appName).replace(/[^a-zA-Z0-9._-]/g, '_')
  if (process.platform === 'win32') return `\\\\.\\pipe\\${safe}-single`
  const dir = socketDir ?? process.env.XDG_RUNTIME_DIR ?? os.tmpdir()
  return path.join(dir, `${safe}-single-${process.getuid?.() ?? 'u'}.sock`)
}

function encodeLine(obj) {
  return Buffer.from(JSON.stringify(obj) + '\n', 'utf8')
}

// 解析一行 JSON；非法/超大返回 null（调用方决定是否断开）
function parseLine(buf) {
  const text = buf.toString('utf8').trim()
  if (!text || Buffer.byteLength(text) > MAX_MESSAGE_BYTES) return null
  try {
    const msg = JSON.parse(text)
    if (msg?.type === 'forward' && Array.isArray(msg.argv)
      && msg.argv.every((a) => typeof a === 'string')) {
      return msg
    }
    return null
  } catch {
    return null
  }
}

// 探测路径上是否已有活的主实例；连不上说明是崩溃残留的 socket 文件
function probeChannel(channelPath, timeoutMs = 200) {
  return new Promise((resolve) => {
    const sock = net.connect(channelPath)
    let done = false
    const finish = (alive) => {
      if (done) return
      done = true
      sock.destroy()
      resolve(alive)
    }
    sock.setTimeout(timeoutMs, () => finish(false))
    sock.once('connect', () => finish(true))
    sock.once('error', () => finish(false))
  })
}

// 主实例：监听通道，收到转发消息回调 onForward(payload)，并回 ack
export async function startPrimary({ channelPath, onForward, onError } = {}) {
  if (!channelPath) throw new Error('channelPath required')
  // 残留文件清理：先探活
  if (process.platform !== 'win32') {
    const alive = await probeChannel(channelPath)
    if (alive) return { started: false, reason: 'already_running' }
    try { await unlink(channelPath) } catch { /* 不存在即可 */ }
  }

  const server = net.createServer((socket) => {
    let chunk = Buffer.alloc(0)
    socket.on('data', (d) => {
      chunk = Buffer.concat([chunk, d])
      if (chunk.length > MAX_MESSAGE_BYTES + 16) {
        socket.write(encodeLine({ ok: false, reason: 'message_too_large' }))
        socket.destroy()
        return
      }
      let nl
      // 一个连接上可能流水线带多行；逐行响应，坏行只回错误不影响后续行
      while ((nl = chunk.indexOf(0x0a)) >= 0) {
        const line = chunk.subarray(0, nl)
        chunk = chunk.subarray(nl + 1)
        const msg = parseLine(line)
        if (!msg) {
          if (!socket.destroyed) socket.write(encodeLine({ ok: false, reason: 'bad_message' }))
          continue
        }
        let result
        try {
          result = onForward?.(msg) ?? { ok: true }
        } catch (err) {
          result = { ok: false, reason: 'handler_error', error: String(err?.message ?? err) }
        }
        // 同步/异步 handler 都支持；每个消息回一行 ack
        Promise.resolve(result)
          .then((r) => {
            if (socket.destroyed) return
            socket.write(encodeLine({ ok: true, ...(r && typeof r === 'object' ? r : {}) }))
          })
          .catch((err) => {
            if (!socket.destroyed) {
              socket.write(encodeLine({ ok: false, reason: 'handler_error', error: String(err?.message ?? err) }))
            }
          })
      }
    })
    // 客户端（第二实例）收到 ack 后半关闭；这里随之收尾
    socket.on('end', () => { if (!socket.destroyed) socket.end() })
    socket.on('error', (err) => onError?.(err))
  })

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(channelPath, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } catch (err) {
    // 两个首启实例竞争同一 path：探测后仍可能在 listen 时撞上 EADDRINUSE
    if (err?.code === 'EADDRINUSE' || err?.code === 'EACCES') {
      server.close()
      return { started: false, reason: 'already_running' }
    }
    throw err
  }

  return {
    started: true,
    channelPath,
    server,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

// 第二实例：把参数发给主实例并等 ack
export function forwardToPrimary(channelPath, payload, { timeoutMs = 1000 } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect(channelPath)
    let chunk = Buffer.alloc(0)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      sock.destroy()
      resolve({ ok: false, reason: 'timeout' })
    }, timeoutMs)
    sock.on('connect', () => sock.write(encodeLine({ type: 'forward', ...payload })))
    sock.on('data', (d) => {
      chunk = Buffer.concat([chunk, d])
      const nl = chunk.indexOf(0x0a)
      if (nl < 0) return
      clearTimeout(timer)
      settled = true
      const line = chunk.subarray(0, nl).toString('utf8')
      try {
        resolve(JSON.parse(line))
      } catch {
        resolve({ ok: false, reason: 'bad_ack' })
      }
      sock.end()
    })
    sock.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // ENOENT：路径不存在；ECONNREFUSED：文件在但无监听（崩溃残留）。
      // 两者都表示当前没有主实例。
      const noPrimary = err.code === 'ECONNREFUSED' || err.code === 'ENOENT'
      resolve({ ok: false, reason: noPrimary ? 'no_primary' : 'error', error: err.code })
    })
    sock.on('close', () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ ok: false, reason: 'closed' })
      }
    })
  })
}

// 高层入口：先尝试转发；没有主实例则自己成为主实例。
// 返回 { role:'secondary', ack } 或 { role:'primary', primary }。
export async function runSingleInstance({ appName, argv = process.argv.slice(2), cwd = process.cwd(), channelPath, onForward } = {}) {
  const addr = channelPath ?? defaultChannelPath(appName)
  const ack = await forwardToPrimary(addr, { argv, cwd })
  if (ack.ok) return { role: 'secondary', channelPath: addr, ack }
  const primary = await startPrimary({ channelPath: addr, onForward })
  if (!primary.started) {
    // 竞争失败：另一个实例刚成为主，再转一次
    const retry = await forwardToPrimary(addr, { argv, cwd })
    return { role: 'secondary', channelPath: addr, ack: retry, raced: true }
  }
  return { role: 'primary', channelPath: addr, primary }
}

// 测试/基准用：唯一临时通道路径
export function tempChannelPath(prefix = 'mini-desktop-test') {
  return path.join(os.tmpdir(), `${prefix}-${process.pid}-${crypto.randomUUID()}.sock`)
}
