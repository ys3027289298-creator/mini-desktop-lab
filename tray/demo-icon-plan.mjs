#!/usr/bin/env node
// tray 图标体积决策：端到端演示与自检。
//   node tray/demo-icon-plan.mjs
//   npm run demo:tray-icons
//
// 对应反馈里的三个交付数 + 两条硬性要求：
//   1) 压缩方案：64 个未压缩位图做无损栅格重编码，实测省 30%（只压保留档）；
//   2) 尺寸保留策略：缩放分布 92% 用户只用 16/24 → 覆盖率核心保留 [16,24]，
//      长尾 [32,48] 经 Δ=节省−代价 判据确认 Δ>0 后裁出，改首次高分屏按需下载；
//   3) 体积目标：目标 90 MiB，方案估算 84.2 MiB，偏差 6.44% ≤ 两成；
//   同一份缩放数据算两次，裁剪结果逐字节一致（含乱序输入）。
//
// 任何一项自检失败，进程以非零码退出；证据写入 artifacts/tray-icon-plan.json。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIconPlan,
  buildIconManifest,
  tierForScaling,
  coverageCore,
  evaluateTierCut,
  createOnDemandIconService,
  STORY_INPUT,
  TOTAL_ICON_FILES,
  FILES_PER_TIER,
  VOLUME_TOLERANCE,
} from './src/icon-plan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reportPath = path.join(here, '..', 'artifacts', 'tray-icon-plan.json');

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, error: String(err?.message ?? err) });
    console.error(`  FAIL  ${name}\n        ${err?.message ?? err}`);
  }
}
function section(title) {
  console.log(`\n=== ${title} ===`);
}
const fmtMiB = (n) => `${Number(n).toFixed(2)} MiB`;

const report = {
  report: 'tray-icon-plan',
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  runtime: { node: process.version, platform: process.platform },
  tolerance: VOLUME_TOLERANCE,
  checksPassed: 0,
  checksFailed: 0,
  failures,
};

// ── 1) 资源清单与实测分布（题面事实）────────────────────────────────────────
section('1. 资源清单与缩放比例分布');

const plan = buildIconPlan();
const manifest = buildIconManifest({ unitBytesByTier: STORY_INPUT.unitBytesByTier });
console.log(`  位图总数 ${manifest.length}（8 状态 × 4 尺寸 × 2 版本），每档 ${FILES_PER_TIER} 个`);
console.log(`  各档原始体积：${Object.entries(plan.inventory.tierRawMiB).map(([t, m]) => `${t}px=${fmtMiB(m)}`).join('  ')}`);
console.log(`  未压缩资源合计 ${fmtMiB(plan.inventory.totalRawMiB)}，对应安装包 ${STORY_INPUT.packagePreviousMiB}→${STORY_INPUT.packageCurrentMiB} MiB 增量`);
for (const row of plan.distribution) {
  console.log(`  缩放 ${row.bucket.padEnd(5)} → ${String(row.tier).padStart(2)}px 档：用户占比 ${(row.share * 100).toFixed(0)}%`);
}

await check('清单确为 64 个位图、每档 16 个', () => {
  assert.equal(TOTAL_ICON_FILES, 64);
  assert.equal(manifest.length, 64);
  assert.equal(new Set(manifest.map((f) => f.key)).size, 64);
  for (const tier of [16, 24, 32, 48]) {
    assert.equal(manifest.filter((f) => f.tier === tier).length, 16);
  }
});
await check('分布锚点：16+24=92%，32+48=8%（<10%）', () => {
  const share = Object.fromEntries(plan.distribution.map((r) => [r.tier, r.share]));
  assert.ok(Math.abs(share[16] + share[24] - 0.92) < 1e-12);
  assert.ok(Math.abs(share[32] + share[48] - 0.08) < 1e-12);
  assert.ok(share[32] + share[48] < 0.1);
});
await check('150% 缩放的反例用户映射到 32px', () => {
  assert.equal(tierForScaling(1.5).tier, 32);
  assert.equal(tierForScaling(1.5).bucket, '150%');
});

// ── 2) 尺寸保留策略：覆盖率核心 + Δ 判据 ───────────────────────────────────
section('2. 尺寸保留策略（覆盖率核心 + Δ=节省−代价 判据）');

const core = coverageCore(STORY_INPUT.scalingDistribution, 0.9);
console.log(`  覆盖率贪心核心：保留 [${core.keep.join(', ')}]，累计覆盖 ${(core.coverage * 100).toFixed(0)}% 用户（目标 ≥90%）`);
for (const c of plan.criterion) {
  console.log(
    `  裁 ${c.tier}px：节省 S=${fmtMiB(c.savingsMiB)}（${c.fileCount} 文件 × ${c.unitKiB} KiB）；`
    + `用户占比 ${(c.userShare * 100).toFixed(0)}% × 模糊度 ${c.blurSeverity} = 伤害 ${c.harm}；`
    + `代价当量 W·H=${fmtMiB(c.costMiB)}（W=${c.harmWeightMiB} MiB）；Δ=${fmtMiB(c.deltaMiB)} → ${c.shouldCut ? '裁' : '保留'}`
    + `；临界估值 W*=${c.breakEvenWeightMiB} MiB；回退档 ${c.fallbackTier}px`,
  );
}

await check('覆盖率核心为 [16,24]、覆盖 92%', () => {
  assert.deepEqual(core.keep, [16, 24]);
  assert.equal(core.coverage, 0.92);
});
await check('Δ 判据对 32/48 两档都为正（6.4 / 25.2 MiB），且 W=40 远低于临界 W*', () => {
  const byTier = Object.fromEntries(plan.criterion.map((c) => [c.tier, c]));
  assert.equal(byTier[32].shouldCut, true);
  assert.equal(byTier[48].shouldCut, true);
  assert.ok(Math.abs(byTier[32].deltaMiB - 6.4) < 1e-6);
  assert.ok(Math.abs(byTier[48].deltaMiB - 25.2) < 1e-6);
  assert.ok(STORY_INPUT.harmWeightMiB < byTier[32].breakEvenWeightMiB);
  assert.ok(STORY_INPUT.harmWeightMiB < byTier[48].breakEvenWeightMiB);
});
await check('Δ 公式本身：Δ=0 边界保守不裁，Δ<0 不裁', () => {
  const zero = evaluateTierCut({ tier: 32, fileCount: 1, unitBytes: 1024, userShare: 0.5, blurSeverity: 0.5, harmWeightBytes: 4096 });
  assert.equal(zero.shouldCut, false);
  const worse = evaluateTierCut({ tier: 32, unitBytes: 512 * 1024, userShare: 0.06, blurSeverity: 2 / 3, harmWeightBytes: 400 * 1024 * 1024 });
  assert.equal(worse.shouldCut, false);
});
await check('最终保留策略：包内只打 [16,24]，[32,48] 改为按需下载', () => {
  assert.deepEqual(plan.retention.keepTiers, [16, 24]);
  assert.deepEqual(plan.retention.cutTiers, [32, 48]);
  assert.deepEqual(plan.retention.onDemandTiers, [32, 48]);
});

// ── 3) 压缩方案与体积目标 ───────────────────────────────────────────────────
section('3. 压缩方案与体积目标核对');

console.log(`  压缩方案：${plan.compression.label}，无损，节省比例 ${(plan.compression.savingRatio * 100).toFixed(0)}%`);
console.log(`  只压缩不裁剪路径：120 − ${fmtMiB(plan.tradeoffGate.compressionOnly.savingsMiB)} = ${fmtMiB(plan.tradeoffGate.compressionOnly.estimatedMiB)}`
  + `（目标 ${STORY_INPUT.volumeTargetMiB} MiB，${plan.tradeoffGate.compressionOnly.meetsTargetCeiling ? '达标' : '未达上限'}）`);
console.log(`  选定方案体积桥：120 − 裁档 ${fmtMiB(plan.volume.cutRawMiB)}`
  + ` − 保留档压缩 ${fmtMiB(plan.volume.compressionSavingsMiB)} = ${fmtMiB(plan.volume.estimatedMiB)}`);
console.log(`  体积目标 ${plan.decisions.volumeTarget.targetMiB} MiB → 估算 ${plan.decisions.volumeTarget.estimatedMiB} MiB`
  + `，偏差 ${plan.decisions.volumeTarget.errorPct}%（容差 ±${plan.decisions.volumeTarget.tolerancePct}%）`);

await check('压缩方案为无损且节省三成', () => {
  assert.equal(plan.compression.lossless, true);
  assert.equal(plan.compression.savingRatio, 0.3);
});
await check('压缩单独不够：108 MiB 仍高于 90 目标上限 → 必须裁尺寸', () => {
  assert.equal(plan.tradeoffGate.compressionOnly.estimatedMiB, 108);
  assert.equal(plan.tradeoffGate.compressionOnly.meetsTargetCeiling, false);
  assert.equal(plan.tradeoffGate.conclusion, 'compression-alone-insufficient');
});
await check('选定方案估算 84.2 MiB，对 90 MiB 目标偏差 6.44% ≤ 两成', () => {
  assert.equal(plan.volume.estimatedMiB, 84.2);
  assert.ok(Math.abs(plan.decisions.volumeTarget.errorPct - 6.4444) < 0.01);
  assert.equal(plan.decisions.volumeTarget.withinTwentyPercent, true);
});
await check('相对膨胀前 80 MiB 基线同样在两成带内（84.2 vs 80 = +5.25%）', () => {
  const errorVsOld = Math.abs(84.2 - 80) / 80;
  assert.ok(errorVsOld <= VOLUME_TOLERANCE);
});

// ── 4) 确定性：同一份缩放数据算两次 ───────────────────────────────────────────
section('4. 确定性：同一份缩放比例数据重算两次');

const run1 = buildIconPlan();
const run2 = buildIconPlan();
const reversedInput = { ...STORY_INPUT, scalingDistribution: [...STORY_INPUT.scalingDistribution].reverse() };
const runReversed = buildIconPlan(reversedInput);
const twiceEqual = JSON.stringify(run1) === JSON.stringify(run2);
const orderIndependentEqual = JSON.stringify(run1) === JSON.stringify(runReversed);
console.log(`  两次结果完全一致：${twiceEqual}`);
console.log(`  分布行逆序输入结果一致：${orderIndependentEqual}`);
console.log(`  两次裁剪结果：keep=[${run1.retention.keepTiers.join(',')}] cut=[${run1.retention.cutTiers.join(',')}]`);
report.determinism = {
  twiceEqual,
  orderIndependentEqual,
  sameCutResult: run1.retention.cutTiers,
  sameKeepResult: run1.retention.keepTiers,
};
await check('重算两次 deepEqual', () => assert.deepEqual(run1, run2));
await check('乱序（逆序）缩放数据给出同一裁剪结果且完整计划一致', () => {
  assert.deepEqual(runReversed.decisions.retention, run1.decisions.retention);
  assert.deepEqual(runReversed, run1);
});

// ── 5) 反例闭环：150% 用户首次遇到 32px → 按需下载，不再模糊 ─────────────────
section('5. 长尾反例闭环：高分屏档位按需下载');

const downloadLog = [];
const service = createOnDemandIconService({
  bundledTiers: plan.retention.keepTiers, // 包内只有 16/24
  load: async ({ key, tier, variant }) => {
    downloadLog.push(key);
    // 宿主实现从更新/CDN 通道取回该档无损位图（这里用描述符模拟）
    const unit = STORY_INPUT.unitBytesByTier[tier];
    return { key, tier, variant, bytes: unit, format: 'png', raster: true };
  },
});

const scaleMap = [1.0, 1.25, 1.5, 2.0].map((s) => ({ scale: s, ...tierForScaling(s) }));
console.log(`  缩放→档位：${scaleMap.map((x) => `${x.scale * 100}%→${x.tier}px${service.isBundled(x.tier) ? '(包内)' : '(按需)'}`).join('  ')}`);

// 题面反例：150% 缩放、warning 状态的用户，托盘需要 32px 图标。
const first32 = await service.requestIcon({ tier: tierForScaling(1.5).tier, state: 'warning', variant: 'normal' });
const second32 = await service.requestIcon({ tier: 32, state: 'warning', variant: 'normal' });
const bundle16 = await service.requestIcon({ tier: 16, state: 'idle', variant: 'normal' });
// 八个状态的 32px 高分屏版本各首次取一次
for (const state of ['idle', 'active', 'syncing', 'paused', 'error', 'warning', 'connected', 'offline']) {
  await service.requestIcon({ tier: 32, state, variant: 'hidpi' });
}
const onDemandStory = {
  scaleToTier: scaleMap.map((x) => ({ scale: x.scale, bucket: x.bucket, tier: x.tier, delivery: service.isBundled(x.tier) ? 'bundle' : 'on-demand' })),
  counterexample: {
    scaling: 1.5,
    neededTier: 32,
    userShare: 0.06,
    firstRequest: { source: first32.source, downloaded: first32.downloaded, key: first32.key },
    secondRequest: { source: second32.source, cached: second32.cached, downloaded: second32.downloaded },
    bundleHit: { tier: bundle16.tier, source: bundle16.source },
  },
  downloadKeys: service.fetchedKeys(),
  fetchCount: service.fetchCount(),
  cacheSize: service.cacheSize(),
  blurAvoided: first32.asset?.tier === 32,
};
report.onDemandStory = onDemandStory;
console.log(`  150% 用户首次请求 32px：${first32.source} downloaded=${first32.downloaded}（key=${first32.key}）`);
console.log(`  再次请求：cached=${second32.cached}；16px 走包内：${bundle16.source}`);
console.log(`  按需下载次数 ${service.fetchCount()}（1 个 normal + 8 个 hidpi 状态），缓存 ${service.cacheSize()} 条`);

await check('150%→32 档不在包内，首次请求触发一次按需下载且拿到正确档位', () => {
  assert.equal(first32.source, 'on-demand');
  assert.equal(first32.downloaded, true);
  assert.equal(first32.asset.tier, 32);
  assert.equal(onDemandStory.blurAvoided, true);
});
await check('同档位重复请求命中缓存、不重复下载', () => {
  assert.equal(second32.cached, true);
  assert.equal(second32.downloaded, false);
});
await check('包内 16 档直接命中 bundle，不产生下载', () => {
  assert.equal(bundle16.source, 'bundle');
});
await check('八个状态的 32px 高分屏图标各下载一次后缓存', () => {
  assert.equal(service.fetchCount(), 9); // warning/normal 1 + 8 状态/hidpi
  assert.equal(service.cacheSize(), 9);
  assert.ok(service.fetchedKeys().every((k) => k.includes('/32/')));
});

// ── 6) 非法输入必须报错（不能给一个看起来可用的裁剪结果）────────────────────
section('6. 非法输入防护');

await check('分布占比合计不为 1 时抛 RangeError', () => {
  assert.throws(
    () => buildIconPlan({ scalingDistribution: [{ tier: 16, share: 0.5 }, { tier: 24, share: 0.3 }] }),
    /合计/,
  );
});
await check('体积容差越界（>100%）时抛 RangeError', () => {
  assert.throws(() => buildIconPlan({ volumeTolerance: 1.5 }), /tolerance|容差|必须在/);
});
await check('缺 loader 时请求未打包档明确报错', async () => {
  const svc = createOnDemandIconService({ bundledTiers: [16, 24] });
  await assert.rejects(() => svc.requestIcon({ tier: 48 }), /load|按需加载器/);
});

// ── 汇总并写报告 ─────────────────────────────────────────────────────────────
report.threeNumbers = plan.decisions;
report.withinTwentyPercent = plan.decisions.volumeTarget.withinTwentyPercent;
report.plan = plan;
report.checksPassed = passed;
report.checksFailed = failed;

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`\n=== 三个交付数 ===`);
console.log(`  压缩方案      ：${plan.decisions.compression.scheme}（无损，省 ${(plan.decisions.compression.savingRatio * 100).toFixed(0)}%）`);
console.log(`  尺寸保留策略  ：包内保留 [${plan.decisions.retention.keepTiers.join(', ')}]px（覆盖 ${plan.decisions.retention.coverageKeptPct}% 用户）；`
  + `裁出 [${plan.decisions.retention.cutTiers.join(', ')}]px 改按需下载`);
console.log(`  体积目标      ：目标 ${plan.decisions.volumeTarget.targetMiB} MiB，估算 ${plan.decisions.volumeTarget.estimatedMiB} MiB，`
  + `偏差 ${plan.decisions.volumeTarget.errorPct}% ≤ ${plan.decisions.volumeTarget.tolerancePct}%（withinTwentyPercent=${report.withinTwentyPercent}）`);
console.log(`\n证据报告已写入：${path.relative(here, reportPath)}`);
console.log(`\n=== 结果：${passed} 项检查通过，${failed} 项失败 ===`);
if (failed > 0) {
  console.error('demo 自检存在失败项');
  process.exitCode = 1;
}
