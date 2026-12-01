// 恢复策略对比仿真：绝对坐标 vs 距主屏中心的相对位置（归一化）。
//
// 用法：node bench/restore-sim.mjs [cases] [seed]
// 产物：artifacts/restore-sim.json（同目录上级 artifacts/）
//
// 所有几何映射都直接调用 ../window/src/window.mjs 的出厂函数，
// 所以报告里的比例就是随仓库代码一起演进的实现的实测结果。

import { writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  mapAbsolute,
  mapRelativeCenter,
  restoreBounds,
  sortScreens,
  isPrimaryScreen,
  overlapArea,
} from '../window/src/window.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ARTIFACTS = path.join(__dirname, '..', 'artifacts')

// ---------- 确定性随机 ----------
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
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)]

// ---------- 屏幕拓扑（主屏恒在 (0,0) 且带 primary） ----------
const S = (x, y, w, h, primary = false) => ({ x, y, w, h, ...(primary ? { primary: true } : {}) })
const topoSingle = (w, h) => [S(0, 0, w, h, true)]
const topoDualSide = () => [S(0, 0, 1920, 1080, true), S(1920, 0, 1920, 1080)]
const topoDualStack = () => [S(0, 0, 1920, 1080, true), S(0, -1080, 1920, 1080)]
const topoDualMixed = () => [S(0, 0, 1920, 1080, true), S(1920, 0, 2560, 1440)]
const topoTriple = () => [S(0, 0, 1920, 1080, true), S(1920, 0, 1920, 1080), S(3840, 0, 1920, 1080)]
const topoDualPortrait = () => [S(0, 0, 1920, 1080, true), S(1920, 0, 1080, 1920)]

const SIZES = [[400, 300], [600, 400], [800, 600], [1000, 700], [1200, 800], [1400, 900], [1600, 900], [900, 1100]]

// ---------- 窗口摆放原型（在保存拓扑的全局坐标系里） ----------
function genWindow(rng, topo) {
  const P = topo.find(isPrimaryScreen) ?? topo[0]
  const arche = pick(rng, ['inside-primary', 'inside-primary', 'inside-screen', 'cross-bar', 'maximized', 'edge-off'])
  const [sw0, sh0] = pick(rng, SIZES)

  if (arche === 'inside-primary') {
    const w = Math.min(sw0, P.w), h = Math.min(sh0, P.h)
    return { x: ri(rng, P.x, P.x + P.w - w), y: ri(rng, P.y, P.y + P.h - h), w, h, arche }
  }
  if (arche === 'inside-screen') {
    const s = pick(rng, topo)
    const w = Math.min(sw0, s.w), h = Math.min(sh0, s.h)
    return { x: ri(rng, s.x, s.x + s.w - w), y: ri(rng, s.y, s.y + s.h - h), w, h, arche }
  }
  if (arche === 'maximized') {
    if (rng() < 0.5) return { x: P.x, y: P.y, w: P.w, h: P.h, arche }
    return { x: P.x, y: P.y, w: P.w, h: P.h - 48, arche } // 留任务栏
  }
  if (arche === 'edge-off') {
    const s = pick(rng, topo)
    const w = Math.min(sw0, s.w), h = Math.min(sh0, s.h)
    const over = ri(rng, 20, Math.max(21, Math.floor(w * 0.5)))
    return { x: s.x + s.w - w + over, y: ri(rng, s.y, s.y + Math.max(1, s.h - h)), w, h, arche }
  }
  // cross-bar：找一对 y 区间重叠、x 相邻的屏，拖成横跨宽条
  const pairs = []
  for (let i = 0; i < topo.length; i++) for (let j = i + 1; j < topo.length; j++) {
    const a = topo[i], b = topo[j]
    const yOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
    const axR = a.x + a.w, bxR = b.x + b.w
    const gap = Math.max(a.x, b.x) - Math.min(axR, bxR)
    if (yOverlap > 200 && gap <= 200) pairs.push([a, b])
  }
  if (!pairs.length) {
    const s = P
    const w = Math.min(sw0, s.w), h = Math.min(sh0, s.h)
    return { x: ri(rng, s.x, s.x + s.w - w), y: ri(rng, s.y, s.y + s.h - h), w, h, arche: 'inside-primary' }
  }
  const [a, b] = pick(rng, pairs)
  const minX = Math.min(a.x, b.x)
  const maxR = Math.max(a.x + a.w, b.x + b.w)
  const h = ri(rng, 120, 420)
  const y0 = Math.max(a.y, b.y)
  const maxH = Math.min(a.h, b.h)
  return {
    x: minX + ri(rng, 0, 40),
    y: y0 + ri(rng, 0, Math.max(0, maxH - h)),
    w: maxR - minX - ri(rng, 0, 40),
    h,
    arche: 'cross-bar',
  }
}

// ---------- 场景族：保存拓扑 → 恢复拓扑（权重合计 100） ----------
const FAMILIES = [
  ['unchanged-single', 28],
  ['unchanged-multi', 16],
  ['unplug-external', 24],
  ['primary-resize', 20],
  ['relayout', 12],
]
function pickFamily(rng) {
  let r = rng() * 100
  for (const [name, w] of FAMILIES) { if ((r -= w) < 0) return name }
  return FAMILIES[0][0]
}

const SIZE_CAT = [[1920, 1080], [2560, 1440], [1366, 768], [3840, 2160], [1680, 1050]]

function buildCase(rng, id) {
  const family = pickFamily(rng)
  let saveTopo, restoreTopo
  if (family === 'unchanged-single') {
    const [w, h] = pick(rng, SIZE_CAT)
    saveTopo = topoSingle(w, h); restoreTopo = saveTopo
  } else if (family === 'unchanged-multi') {
    saveTopo = pick(rng, [topoDualSide(), topoDualMixed(), topoTriple(), topoDualPortrait(), topoDualStack()])
    restoreTopo = saveTopo
  } else if (family === 'unplug-external') {
    saveTopo = pick(rng, [topoDualSide(), topoDualMixed(), topoTriple(), topoDualPortrait()])
    restoreTopo = [S(saveTopo[0].x, saveTopo[0].y, saveTopo[0].w, saveTopo[0].h, true)]
  } else if (family === 'primary-resize') {
    const savePrimarySize = pick(rng, SIZE_CAT)
    const multi = rng() < 0.45
    saveTopo = multi
      ? pick(rng, [topoDualSide(), topoDualMixed()])
      : topoSingle(savePrimarySize[0], savePrimarySize[1])
    const sp = saveTopo.find(isPrimaryScreen)
    const others = SIZE_CAT.filter(([w, h]) => w !== sp.w || h !== sp.h)
    const [rw, rh] = pick(rng, others)
    restoreTopo = topoSingle(rw, rh)
  } else {
    saveTopo = pick(rng, [topoDualSide(), topoDualMixed(), topoTriple()])
    const alts = [topoDualStack(), topoDualSide(), topoDualMixed(), topoDualPortrait()].filter(
      (t) => JSON.stringify(sortScreens(t).map((s) => [s.x, s.y, s.w, s.h]))
        !== JSON.stringify(sortScreens(saveTopo).map((s) => [s.x, s.y, s.w, s.h])),
    )
    restoreTopo = pick(rng, alts.length ? alts : [topoDualStack()])
  }
  const saved = genWindow(rng, saveTopo)
  return { id, family, saveTopo, restoreTopo, saved, savePrimary: saveTopo.find(isPrimaryScreen) ?? saveTopo[0] }
}

// ---------- 可见性度量 ----------
function landing(rect, topo) {
  let vis = 0
  for (const s of topo) vis += overlapArea(rect, s)
  const area = Math.max(1, rect.w * rect.h)
  const frac = Math.min(1, vis / area)
  const eps = 1e-6
  const fullyOne = topo.some((s) =>
    rect.x >= s.x - eps && rect.y >= s.y - eps
    && rect.x + rect.w <= s.x + s.w + eps && rect.y + rect.h <= s.y + s.h + eps)
  return { any: vis > 0, frac, landed50: frac >= 0.5, fullyOne }
}

function pixelRelative(bounds, sp, rp) {
  const scx = sp.x + sp.w / 2, scy = sp.y + sp.h / 2
  const rcx = rp.x + rp.w / 2, rcy = rp.y + rp.h / 2
  const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2
  return { x: Math.round(bounds.x + (rcx - scx)), y: Math.round(bounds.y + (rcy - scy)), w: bounds.w, h: bounds.h }
}

function emptyAgg() {
  return { n: 0, any: 0, landed50: 0, fullyOne: 0, visSum: 0, clampedFully: 0 }
}
function accumulate(agg, m, clamped) {
  agg.n++
  if (m.any) agg.any++
  if (m.landed50) agg.landed50++
  if (m.fullyOne) agg.fullyOne++
  agg.visSum += m.frac
  if (clamped?.fullyOne) agg.clampedFully++
}
function rate(agg) {
  const n = agg.n || 1
  return {
    n: agg.n,
    anyRate: +(agg.any / n).toFixed(4),
    landedRate: +(agg.landed50 / n).toFixed(4),
    fullyContainedRate: +(agg.fullyOne / n).toFixed(4),
    meanVisibleFraction: +(agg.visSum / n).toFixed(4),
    afterClampFullyContainedRate: +(agg.clampedFully / n).toFixed(4),
  }
}

async function main() {
  const N = Number(process.argv[2] ?? 50000)
  const SEED = Number(process.argv[3] ?? 20261202)
  const rng = mulberry32(SEED)

  const overall = { absolute: emptyAgg(), relative: emptyAgg(), relativePixels: emptyAgg() }
  const byFamily = {}
  let determinismViolations = 0
  let shuffleChecks = 0

  for (let i = 0; i < N; i++) {
    const c = buildCase(rng, i)
    const rp = c.restoreTopo.find(isPrimaryScreen) ?? c.restoreTopo[0]
    const raws = {
      absolute: mapAbsolute(c.saved),
      relative: mapRelativeCenter(c.saved, c.savePrimary, rp),
      relativePixels: pixelRelative(c.saved, c.savePrimary, rp),
    }
    for (const key of Object.keys(raws)) {
      const m = landing(raws[key], c.restoreTopo)
      const clamped = restoreBounds(raws[key], c.restoreTopo)
      const cm = landing(clamped, c.restoreTopo)
      accumulate(overall[key], m, cm)
      byFamily[c.family] ??= { absolute: emptyAgg(), relative: emptyAgg(), relativePixels: emptyAgg() }
      accumulate(byFamily[c.family][key], m, cm)
    }
    // 稳定性：打乱恢复屏枚举顺序 6 次，restoreBounds 结果必须逐字节一致
    const base = restoreBounds(c.saved, c.restoreTopo)
    for (let k = 0; k < 6; k++) {
      const shuffled = [...c.restoreTopo]
      for (let j = shuffled.length - 1; j > 0; j--) {
        const q = Math.floor(rng() * (j + 1)); [shuffled[j], shuffled[q]] = [shuffled[q], shuffled[j]]
      }
      shuffleChecks++
      const got = restoreBounds(c.saved, shuffled)
      if (JSON.stringify(got) !== JSON.stringify(base)) determinismViolations++
    }
  }

  const summary = {
    meta: {
      at: new Date().toISOString(),
      node: process.version,
      seed: SEED,
      cases: N,
      shuffleChecks,
      determinismViolations,
      metric: 'landedRate = 原始映射（夹取前）下窗口与当前屏幕集合交集面积 ≥ 窗面积 50% 的比例',
    },
    overall: {
      absolute: rate(overall.absolute),
      relativeCenter: rate(overall.relative),
      relativePixelsExtra: rate(overall.relativePixels),
    },
    byFamily: Object.fromEntries(Object.entries(byFamily).map(([f, a]) => [f, {
      absolute: rate(a.absolute),
      relativeCenter: rate(a.relative),
      relativePixelsExtra: rate(a.relativePixels),
    }])),
  }
  // 排序选策略：主指标 landedRate，平局看 fullyContainedRate，再平局选简单的 absolute
  const ranked = ['absolute', 'relativeCenter'].map((k) => ({ strategy: k, ...summary.overall[k === 'relativeCenter' ? 'relativeCenter' : 'absolute'] }))
  ranked.sort((a, b) => b.landedRate - a.landedRate || b.fullyContainedRate - a.fullyContainedRate || a.strategy.localeCompare(b.strategy))
  summary.ranking = ranked
  summary.selected = ranked[0].strategy

  await mkdir(ARTIFACTS, { recursive: true })
  await writeFile(path.join(ARTIFACTS, 'restore-sim.json'), JSON.stringify(summary, null, 2) + '\n')

  // 控制台表格
  const pct = (x) => (x * 100).toFixed(1) + '%'
  console.log(`\n=== 恢复策略落地比例（N=${N}, seed=${SEED}）===`)
  console.log('策略                 anyIntersect  landed(≥50%)  fullyOnOne  meanVis  clamp后全可见')
  for (const [label, k] of [['绝对坐标', 'absolute'], ['相对中心(归一)', 'relativeCenter'], ['相对中心(像素)', 'relativePixelsExtra']]) {
    const r = summary.overall[k]
    console.log(
      `${label.padEnd(18)} ${pct(r.anyRate).padStart(10)}  ${pct(r.landedRate).padStart(12)}  ${pct(r.fullyContainedRate).padStart(10)}  ${pct(r.meanVisibleFraction).padStart(8)}  ${pct(r.afterClampFullyContainedRate).padStart(14)}`,
    )
  }
  console.log('\n分族 landed(≥50%) / fullyOnOne：')
  for (const [f, r] of Object.entries(summary.byFamily)) {
    console.log(
      `${f.padEnd(18)} abs ${pct(r.absolute.landedRate).padStart(6)}/${pct(r.absolute.fullyContainedRate).padStart(6)}`
      + `  rel ${pct(r.relativeCenter.landedRate).padStart(6)}/${pct(r.relativeCenter.fullyContainedRate).padStart(6)}`
      + `  relPx ${pct(r.relativePixelsExtra.landedRate).padStart(6)}/${pct(r.relativePixelsExtra.fullyContainedRate).padStart(6)}`
      + `  (n=${r.absolute.n})`,
    )
  }
  console.log(`\n枚举顺序打乱校验：${shuffleChecks} 次，不一致 ${determinismViolations} 次`)
  console.log(`排序结果：${ranked.map((r) => `${r.strategy}(${pct(r.landedRate)})`).join(' > ')} → 选用 ${summary.selected}`)
  console.log(`JSON 已写入 ${path.join(ARTIFACTS, 'restore-sim.json')}\n`)
}

main().catch((err) => { console.error(err); process.exit(1) })
