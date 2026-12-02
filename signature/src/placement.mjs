// 结论 1（校验位置对照与选型）：
// 方案 A「构建脚本开头校验」：实现简单，检查逻辑和构建脚本同生共死 ——
//   直接调签名器、单独的 sign job、本地手动签名、旧分支里的旧脚本、把校验吞掉的写法，都会绕过它。
// 方案 B「独立准入检查」：一个单独的 gate（独立脚本/独立 CI 必过任务），构建/签名必须通过它才能开始，
//   平台级 required check + needs 依赖，不随构建脚本或分支变化而被跳过。
//
// 选型口径（题目指定）：各算一次「漏检次数」与「构建耗时」，按这两项排序。
// 排序采用安全优先的字典序：先比年漏检次数（一次漏检就是一个用户装不上的发布，即本次事故本身），
// 漏检相同再比构建耗时。结论：B（admission_gate）。

import { evaluateX509Cert } from './cert-policy.mjs';

export const PLACEMENT = Object.freeze({
  scriptHead: 'script_head',
  admissionGate: 'admission_gate',
});

// 一年里所有「会产出签名包」的调用路径。
// annualEvents：该路径每年发生的次数（按团队典型节奏取值，可在 benchmark/流水线里替换成真实统计）。
// dangerFraction：事件落在「证书剩余 < 30 天」危险窗口的比例，闭式取 30/365（事件在年内近似均匀）。
// 两个布尔表示该路径上两种位置是否真的拦得住。
export const BUILD_PATHS = Object.freeze([
  {
    id: 'ci_main',
    desc: 'CI 主流水线：跑含开头校验的构建脚本，校验失败即 exit 非零',
    annualEvents: 52, // 每周一个正式版本
    scriptHeadCovered: true,
    gateCovered: true,
  },
  {
    id: 'ci_hotfix',
    desc: 'CI 热修流水线：同一套构建脚本',
    annualEvents: 12, // 平均每月一个热修
    scriptHeadCovered: true,
    gateCovered: true,
  },
  {
    id: 'ci_sign_only_job',
    desc: 'CI 上单独的签名/重签任务，直接调 signtool/codesign，不经过构建脚本开头',
    annualEvents: 6,
    scriptHeadCovered: false,
    gateCovered: true, // 独立 gate 是签名任务的 needs 前置 / required check
  },
  {
    id: 'local_manual_sign',
    desc: '本地或应急机手动签名（构建后手工 signtool/codesign）',
    annualEvents: 8,
    scriptHeadCovered: false,
    gateCovered: true, // 签名包装器首行动用同一个 admission CLI；发布通道只收带 gate 回执的产物
  },
  {
    id: 'legacy_branch_script',
    desc: '旧热修分支自带的旧版构建脚本（当时还没有校验）',
    annualEvents: 2,
    scriptHeadCovered: false,
    gateCovered: true, // gate 在平台层，不在分支脚本里，旧脚本绕不过 required check
  },
]);

export const DANGER_WINDOW_DAYS = 30;
export const YEAR_DAYS = 365;
export const DANGER_FRACTION = DANGER_WINDOW_DAYS / YEAR_DAYS;

// CI 上一个轻量独立任务的固定编排开销（调度 + checkout + 准备 Node），毫秒。
// 这是平台经验值（GitHub Actions 类轻量 job 通常 10–20s），bench 里做敏感性区间标注。
export const CI_GATE_JOB_OVERHEAD_MS = 15_000;
// 典型桌面端构建+打包时长，用于算开销占比。
export const TYPICAL_BUILD_MS = 5 * 60 * 1000;

// 闭式年漏检期望：某方案没盖住的路径，其年事件数 × 落入危险窗口的比例，求和。
export function expectedAnnualMisses(placement, paths = BUILD_PATHS) {
  const coveredKey = placement === PLACEMENT.scriptHead ? 'scriptHeadCovered' : 'gateCovered';
  const uncoveredEvents = paths
    .filter((p) => !p[coveredKey])
    .reduce((sum, p) => sum + p.annualEvents, 0);
  return uncoveredEvents * DANGER_FRACTION;
}

// 确定性伪随机（mulberry32），保证仿真可复现、不依赖 Math.random。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 多年确定性仿真：每年一条 30 天危险窗口，把每条路径的 annualEvents 个事件
// 均匀投到一年的第 0..364 天；事件落在危险窗口内且该方案没盖住，记一次漏检。
// 返回多年年均漏检次数（与闭式期望同口径，用于 ±20% 校准）。
export function simulateAnnualMisses(placement, { years = 100, seed = 20261203, paths = BUILD_PATHS } = {}) {
  const coveredKey = placement === PLACEMENT.scriptHead ? 'scriptHeadCovered' : 'gateCovered';
  const rand = mulberry32(seed);
  let totalMisses = 0;
  const perYear = [];
  for (let y = 0; y < years; y++) {
    let misses = 0;
    for (const p of paths) {
      if (p[coveredKey]) continue;
      for (let i = 0; i < p.annualEvents; i++) {
        const day = Math.floor(rand() * YEAR_DAYS); // 0..364 均匀
        // 危险窗口取年尾最后 30 天（换证流程在阈值点启动、恰好到期换完的口径）。
        if (day >= YEAR_DAYS - DANGER_WINDOW_DAYS) misses += 1;
      }
    }
    totalMisses += misses;
    perYear.push(misses);
  }
  return {
    placement,
    years,
    seed,
    totalMisses,
    annualized: totalMisses / years,
    worstYearMisses: Math.max(...perYear),
    perYear,
  };
}

// 耗时模型（毫秒）。
// A：校验作为构建脚本内的同步函数调用，额外开销 ≈ 一次真实证书解析+判定。
// B-step：独立 gate 以独立进程/第一步运行，额外开销 ≈ Node 启动 + 一次解析。
// B-job：独立 CI 任务（最严格、无法绕过的形态），再叠加编排固定开销。
export function placementTimeModel({ checkInProcMs, cliProcessMs, ciOverheadMs = CI_GATE_JOB_OVERHEAD_MS } = {}) {
  return {
    [PLACEMENT.scriptHead]: {
      form: 'in-process check',
      addedMs: checkInProcMs,
      criticalPathAddedMs: checkInProcMs,
    },
    admissionGateStep: {
      form: 'standalone gate CLI as mandatory first step',
      addedMs: cliProcessMs,
      criticalPathAddedMs: cliProcessMs,
    },
    [PLACEMENT.admissionGate]: {
      form: 'standalone required CI job with needs dependency',
      addedMs: cliProcessMs + ciOverheadMs,
      criticalPathAddedMs: cliProcessMs + ciOverheadMs,
      ciOverheadMs,
    },
  };
}

// 实测证书判定耗时（多次迭代取中位数），bench 用。
export function measureCertCheckLatency(cert, { iterations = 1000, now = Date.now() } = {}) {
  // 先热一次（X509Certificate 解析也计入，因为脚本开头也要解析文件）。
  evaluateX509Cert(cert, { now });
  const samples = [];
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    evaluateX509Cert(cert, { now });
    samples.push(performance.now() - start);
  }
  void t0;
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.floor(samples.length * 0.95)];
  const mean = samples.reduce((s, x) => s + x, 0) / samples.length;
  return { iterations, medianMs: median, p95Ms: p95, meanMs: mean };
}

// 排序选型：先漏检次数（升序），再关键路径耗时（升序）。
export function rankPlacements(rows) {
  return [...rows].sort((a, b) =>
    a.missesPerYear - b.missesPerYear || a.criticalPathAddedMs - b.criticalPathAddedMs);
}

// 给出完整对照结论（bench / README / 流水线评审共用同一口径）。
export function comparePlacements(timing = {}) {
  const missA = expectedAnnualMisses(PLACEMENT.scriptHead);
  const missB = expectedAnnualMisses(PLACEMENT.admissionGate);
  const simA = simulateAnnualMisses(PLACEMENT.scriptHead);
  const simB = simulateAnnualMisses(PLACEMENT.admissionGate);
  const time = placementTimeModel(timing);

  const rows = [
    {
      placement: PLACEMENT.scriptHead,
      label: '构建脚本开头校验',
      missesPerYearFormula: missA,
      missesPerYearSimulated: simA.annualized,
      worstYearMisses: simA.worstYearMisses,
      uncaughtPathClasses: BUILD_PATHS.filter((p) => !p.scriptHeadCovered).map((p) => p.id),
      criticalPathAddedMs: time[PLACEMENT.scriptHead].criticalPathAddedMs,
      overheadRatioOfTypicalBuild: time[PLACEMENT.scriptHead].criticalPathAddedMs / TYPICAL_BUILD_MS,
      bypassable: true,
    },
    {
      placement: PLACEMENT.admissionGate,
      label: '独立准入检查（必过闸门）',
      missesPerYearFormula: missB,
      missesPerYearSimulated: simB.annualized,
      worstYearMisses: simB.worstYearMisses,
      uncaughtPathClasses: BUILD_PATHS.filter((p) => !p.gateCovered).map((p) => p.id),
      criticalPathAddedMs: time[PLACEMENT.admissionGate].criticalPathAddedMs,
      overheadRatioOfTypicalBuild: time[PLACEMENT.admissionGate].criticalPathAddedMs / TYPICAL_BUILD_MS,
      bypassable: false,
      forms: {
        step: time.admissionGateStep,
        job: time[PLACEMENT.admissionGate],
      },
    },
  ];

  const ranked = rankPlacements(rows.map((r) => ({
    placement: r.placement,
    missesPerYear: r.missesPerYearFormula,
    criticalPathAddedMs: r.criticalPathAddedMs,
  }))).map((r) => r.placement);

  return {
    rule: 'lexicographic: (annualMisses asc, criticalPathAddedMs asc)',
    ranked,
    chosen: ranked[0],
    rows,
    residualRisk: '方案 B 仍需运维兜底：持有 HSM/证书私钥的人在流水线之外直接签名属于权限管控问题，'
      + '由 HSM 授权、签名审计与发布通道只收 gate 回执共同闭合，不在两个放置位置的差异内。',
  };
}
