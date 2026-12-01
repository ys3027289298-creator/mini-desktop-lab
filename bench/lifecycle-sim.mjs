// 引用计数粒度对比仿真：
//  在带类别（窗口/托盘/后台任务）的随机会话轨迹上，对比
//  G-token   出厂 createLifecycle：三类、类内 token 句柄、归零沿触发 onExit、重复释放报错
//  N-main    朴素接线：主窗口 closed 直接 app.quit()（引用计数要替代的反模式）
//  N-lastWin 朴素接线：最后一个窗口关闭就退出（无视托盘/后台任务）
//  G-coarse  扁平/分类数字计数器：重复 close 事件会把计数减穿、误判归零
//
// 用法：node bench/lifecycle-sim.mjs
// 产物：artifacts/lifecycle-sim.json

import { writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createLifecycle, LifecycleError } from '../lifecycle/src/lifecycle.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ARTIFACTS = path.join(__dirname, '..', 'artifacts')

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const ri = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1))

// 生成一条会话轨迹。
// tokens: [{cat, id, releasedAt?}]；events: 按时间排列的释放事件 {cat,id,kind,dup?}
function genTrace(rng) {
  const nWin = 1 + ri(rng, 0, 3) // 主窗口 + 0..3 子窗口
  const tray = rng() < 0.75
  const trayQuit = tray && rng() < 0.35
  const nTask = ri(rng, 0, 3)
  const taskDone = Array.from({ length: nTask }, () => rng() < 0.8)

  const tokens = []
  for (let i = 0; i < nWin; i++) tokens.push({ cat: 'window', id: `w${i}`, main: i === 0 })
  if (tray) tokens.push({ cat: 'tray', id: 'tray' })
  for (let i = 0; i < nTask; i++) tokens.push({ cat: 'task', id: `t${i}` })

  // 释放事件：所有窗口都会关；任务按概率完成；托盘按概率从菜单退出
  const events = []
  for (let i = 0; i < nWin; i++) events.push({ cat: 'window', id: `w${i}`, main: i === 0 })
  taskDone.forEach((done, i) => { if (done) events.push({ cat: 'task', id: `t${i}` }) })
  if (trayQuit) events.push({ cat: 'tray', id: 'tray' })

  // 时间线洗牌（主窗口在关闭顺序中的位置随机 = 「先关主窗口」场景）
  for (let i = events.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[events[i], events[j]] = [events[j], events[i]]
  }
  return { tokens, events, tray, trayQuit, nWin, nTask, taskDone }
}

// 用出厂生命周期重放轨迹，返回退出信号次数与违规
function replayTokenLifecycle(trace) {
  let exits = 0
  const lc = createLifecycle({ onExit: () => { exits++ } })
  const handles = new Map()
  for (const t of trace.tokens) handles.set(t.id, lc.retain(t.cat, { id: t.id }))
  let doubleReject = 0
  for (const ev of trace.events) {
    try {
      lc.release(handles.get(ev.id))
    } catch (e) {
      if (e instanceof LifecycleError) doubleReject++
      else throw e
    }
  }
  // 地面真值：所有 token 是否都释放了
  const allReleased = trace.events.length === trace.tokens.length
  // 正确行为：全释放 → 恰好 1 次退出信号；否则 0 次
  const expectedExits = allReleased ? 1 : 0
  return { exits, expectedExits, correct: exits === expectedExits, doubleReject }
}

// 朴素主窗口关闭即退出
function evalNaiveMain(trace) {
  // 用事件流维护各类存活数（释放事件生效后）
  const live = { window: trace.nWin, tray: trace.tray ? 1 : 0, task: trace.nTask }
  let fired = false
  let spurious = false
  for (const ev of trace.events) {
    live[ev.cat]--
    if (ev.main && !fired) {
      fired = true
      const other = live.window + live.tray + live.task // 主 token 已减
      if (other > 0) spurious = true
    }
  }
  return { mainClosed: trace.events.some((e) => e.main), fired, spurious }
}

// 朴素「最后一个窗口关闭即退出」
function evalNaiveLastWindow(trace) {
  const live = { window: trace.nWin, tray: trace.tray ? 1 : 0, task: trace.nTask }
  let spurious = false, fired = false
  for (const ev of trace.events) {
    live[ev.cat]--
    if (ev.cat === 'window' && live.window === 0 && !fired) {
      fired = true
      if (live.tray + live.task > 0) spurious = true
    }
  }
  return { fired, spurious }
}

// 粗粒度数字计数器 + 重复 close 事件：
// 用「真实已释放 token 集合」做地面真值，计数器每次递减后若归零，
// 但仍有真实 token 存活 → 误判退出；类别计数器则会被减成负数。
function evalCoarseDuplicate(rng, n) {
  let coarseFalseExitTraces = 0
  let categoryNegative = 0
  let tokenRejected = 0
  for (let i = 0; i < n; i++) {
    const trace = genTrace(rng)
    const dupEv = trace.events.find((e) => e.cat === 'window') ?? trace.events[0]
    if (!dupEv) continue

    // 扁平计数器（所有类别一个整数）
    let refs = trace.tokens.length
    const released = new Set()
    let falseZeroThisTrace = false
    const dec = (ev, extra) => {
      refs--
      if (!extra) released.add(ev.id)
      if (refs === 0) {
        const genuinelyLive = trace.tokens.length - released.size
        if (genuinelyLive > 0) falseZeroThisTrace = true
      }
    }
    for (const ev of trace.events) {
      dec(ev, false)
      if (ev === dupEv) dec(ev, true) // 同一窗口的 closed 被派发两次
    }
    if (falseZeroThisTrace) coarseFalseExitTraces++

    // 三类数字计数器：重复减 window 计数会把 W 减穿
    const cat = { window: trace.nWin, tray: trace.tray ? 1 : 0, task: trace.nTask }
    for (const ev of trace.events) {
      cat[ev.cat]--
      if (ev === dupEv) cat[ev.cat]--
    }
    if (cat.window < 0 || cat.tray < 0 || cat.task < 0) categoryNegative++

    // 出厂 token 模型：同一 token 第二次 release 被显式拒绝，状态不受污染
    const lc = createLifecycle()
    const handles = new Map()
    for (const t of trace.tokens) handles.set(t.id, lc.retain(t.cat))
    lc.release(handles.get(dupEv.id))
    try {
      lc.release(handles.get(dupEv.id))
    } catch (e) {
      if (e instanceof LifecycleError) tokenRejected++
    }
  }
  return { checked: n, coarseFalseExitTraces, categoryNegative, tokenDoubleReleaseRejected: tokenRejected }
}

function runSeed(seed, tracesPerSeed) {
  const rng = mulberry32(seed)
  const traces = Array.from({ length: tracesPerSeed }, () => genTrace(rng))

  let refCorrect = 0, refWrong = 0
  let mainSpurious = 0, mainClosedN = 0
  let lastSpurious = 0, lastFiredN = 0
  for (const tr of traces) {
    const r = replayTokenLifecycle(tr)
    if (r.correct) refCorrect++; else refWrong++
    const nm = evalNaiveMain(tr)
    if (nm.mainClosed) { mainClosedN++; if (nm.spurious) mainSpurious++ }
    const nl = evalNaiveLastWindow(tr)
    if (nl.fired) { lastFiredN++; if (nl.spurious) lastSpurious++ }
  }
  const dup = evalCoarseDuplicate(rng, 20000)
  return {
    seed,
    n: traces.length,
    tokenModel: { correct: refCorrect, wrong: refWrong, correctnessRate: +(refCorrect / traces.length).toFixed(6) },
    naiveMainClose: {
      tracesWithMainClose: mainClosedN,
      spuriousEarlyExit: mainSpurious,
      spuriousRateAmongMainClose: +(mainSpurious / Math.max(1, mainClosedN)).toFixed(4),
      spuriousRateAllTraces: +(mainSpurious / traces.length).toFixed(4),
    },
    naiveLastWindow: {
      tracesWindowClosed: lastFiredN,
      spuriousWhileTrayOrTask: lastSpurious,
      spuriousRateAmongWindowEnd: +(lastSpurious / Math.max(1, lastFiredN)).toFixed(4),
    },
    duplicateClose: dup,
  }
}

async function main() {
  const PER = 100000
  const DUP_N = 20000
  const seeds = [20261202, 42, 7]
  const rounds = seeds.map((s) => runSeed(s, PER))

  const pooled = {
    traces: rounds.reduce((n, r) => n + r.n, 0),
    tokenModelWrong: rounds.reduce((n, r) => n + r.tokenModel.wrong, 0),
    mainSpurious: rounds.reduce((n, r) => n + r.naiveMainClose.spuriousEarlyExit, 0),
    mainClosedN: rounds.reduce((n, r) => n + r.naiveMainClose.tracesWithMainClose, 0),
    lastSpurious: rounds.reduce((n, r) => n + r.naiveLastWindow.spuriousWhileTrayOrTask, 0),
    lastFiredN: rounds.reduce((n, r) => n + r.naiveLastWindow.tracesWindowClosed, 0),
    dupChecked: rounds.reduce((n, r) => n + r.duplicateClose.checked, 0),
    coarseFalseExit: rounds.reduce((n, r) => n + r.duplicateClose.coarseFalseExitTraces, 0),
    categoryNegative: rounds.reduce((n, r) => n + r.duplicateClose.categoryNegative, 0),
    tokenDoubleRejected: rounds.reduce((n, r) => n + r.duplicateClose.tokenDoubleReleaseRejected, 0),
  }
  const result = {
    meta: { at: new Date().toISOString(), node: process.version, tracesPerSeed: PER, duplicatePerSeed: DUP_N, seeds },
    rounds,
    pooled: {
      ...pooled,
      tokenModelCorrectness: +(1 - pooled.tokenModelWrong / pooled.traces).toFixed(6),
      naiveMainSpuriousRate: +(pooled.mainSpurious / pooled.mainClosedN).toFixed(4),
      naiveLastWindowSpuriousRate: +(pooled.lastSpurious / pooled.lastFiredN).toFixed(4),
      coarseCounterFalseExitRateOnDup: +(pooled.coarseFalseExit / pooled.dupChecked).toFixed(4),
      categoryCounterNegativeRateOnDup: +(pooled.categoryNegative / pooled.dupChecked).toFixed(4),
      tokenDoubleReleaseRejectRate: +(pooled.tokenDoubleRejected / pooled.dupChecked).toFixed(4),
    },
  }

  await mkdir(ARTIFACTS, { recursive: true })
  await writeFile(path.join(ARTIFACTS, 'lifecycle-sim.json'), JSON.stringify(result, null, 2) + '\n')

  console.log('\n=== 引用计数粒度仿真（每 seed', PER, '条轨迹 ×', seeds.length, 'seeds）===')
  for (const r of rounds) {
    console.log(
      `seed ${r.seed}: token模型正确率 ${(r.tokenModel.correctnessRate * 100).toFixed(2)}% | `
      + `主窗口关闭即退的误退率 ${(r.naiveMainClose.spuriousRateAmongMainClose * 100).toFixed(1)}% `
      + `(${r.naiveMainClose.spuriousEarlyExit}/${r.naiveMainClose.tracesWithMainClose}) | `
      + `最后窗关闭即退误退率 ${(r.naiveLastWindow.spuriousRateAmongWindowEnd * 100).toFixed(1)}%`,
    )
  }
  const p = result.pooled
  console.log('\n汇总：')
  console.log(`  类内 token 模型退出时机错误：${p.tokenModelWrong}/${p.traces}`)
  console.log(`  朴素「主窗口 closed → quit」在主窗口关闭时仍有其它引用存活的比例：${(p.naiveMainSpuriousRate * 100).toFixed(1)}%`)
  console.log(`  朴素「最后窗口关闭 → quit」撞上托盘/任务仍存活的比例：${(p.naiveLastWindowSpuriousRate * 100).toFixed(1)}%`)
  console.log(`  重复 close 实验 ${p.dupChecked} 例：扁平计数器误判归零 ${p.coarseFalseExit}（${(p.coarseFalseExit / p.dupChecked * 100).toFixed(1)}%）；`
    + `分类计数器减穿为负 ${p.categoryNegative}（${(p.categoryNegative / p.dupChecked * 100).toFixed(1)}%）；`
    + `token 模型第二次释放被拒绝 ${p.tokenDoubleRejected}（${(p.tokenDoubleRejected / p.dupChecked * 100).toFixed(1)}%）`)
  console.log(`JSON 已写入 ${path.join(ARTIFACTS, 'lifecycle-sim.json')}\n`)
}

main().catch((err) => { console.error(err); process.exit(1) })
