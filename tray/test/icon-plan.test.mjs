
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICON_STATES,
  SIZE_TIERS,
  ICON_VARIANTS,
  FILES_PER_TIER,
  TOTAL_ICON_FILES,
  LOSSLESS_COMPRESSION,
  STORY_INPUT,
  buildIconManifest,
  tierRawBytes,
  normalizeDistribution,
  tierForScaling,
  nearestTier,
  blurSeverityForUpscale,
  coverageCore,
  evaluateTierCut,
  estimatePackage,
  evaluateVolumeTarget,
  buildIconPlan,
  createOnDemandIconService,
} from '../src/icon-plan.mjs';

const MIB = 1024 * 1024;
const plan = buildIconPlan();

test('资源清单：8 状态 × 4 尺寸 × 2 版本 = 64 个位图，每档 16 个', () => {
  assert.equal(ICON_STATES.length, 8);
  assert.deepEqual(SIZE_TIERS, [16, 24, 32, 48]);
  assert.deepEqual(ICON_VARIANTS, ['normal', 'hidpi']);
  assert.equal(FILES_PER_TIER, 16);
  assert.equal(TOTAL_ICON_FILES, 64);
  const manifest = buildIconManifest({ unitBytesByTier: STORY_INPUT.unitBytesByTier });
  assert.equal(manifest.length, 64);
  const keys = new Set(manifest.map((f) => f.key));
  assert.equal(keys.size, 64);
  for (const tier of SIZE_TIERS) {
    assert.equal(manifest.filter((f) => f.tier === tier).length, 16);
  }
});

test('缩放分布锚点：16+24 占 92%，32+48 合计 8%（不到一成），合计为 1', () => {
  const rows = normalizeDistribution(STORY_INPUT.scalingDistribution);
  const shareOf = (tier) => rows.find((r) => r.tier === tier).share;
  assert.ok(Math.abs(rows.reduce((s, r) => s + r.share, 0) - 1) < 1e-9);
  assert.ok(Math.abs(shareOf(16) + shareOf(24) - 0.92) < 1e-12);
  const high = shareOf(32) + shareOf(48);
  assert.ok(Math.abs(high - 0.08) < 1e-12);
  assert.ok(high < 0.1);
});

test('150% 系统缩放映射到 32px 档位（题面反例）', () => {
  assert.equal(tierForScaling(1.5).tier, 32);
  assert.equal(tierForScaling(1).tier, 16);
  assert.equal(tierForScaling(2).tier, 48);
  assert.equal(tierForScaling(1.25).tier, 24);
  // 等距时确定性取较小档：175% 距 150%/200% 都是 0.25 → 32
  assert.equal(tierForScaling(1.75).tier, 32);
});

test('单档体积 = 文件数 × 单文件大小；四档未压缩资源合计 40 MiB', () => {
  const raw = tierRawBytes({ unitBytesByTier: STORY_INPUT.unitBytesByTier });
  assert.equal(raw[16], 16 * 128 * 1024);
  assert.equal(raw[24], 16 * 256 * 1024);
  assert.equal(raw[32], 16 * 512 * 1024);
  assert.equal(raw[48], 16 * 1664 * 1024);
  const total = Object.values(raw).reduce((a, b) => a + b, 0);
  assert.equal(total, 40 * MIB);
  assert.equal(plan.inventory.totalRawMiB, 40);
});

test('覆盖率核心：按占比贪心保留累计 ≥90% 的最小集合 → [16,24]，覆盖 92%', () => {
  const core = coverageCore(STORY_INPUT.scalingDistribution, 0.9);
  assert.deepEqual(core.keep, [16, 24]);
  assert.equal(core.coverage, 0.92);
  assert.deepEqual(core.ranked.map((r) => r.tier), [16, 24, 32, 48]);
});

test('覆盖率策略随数据变化：高档用户占绝对多数时核心翻转为 [32,48]', () => {
  const flipped = [
    { tier: 16, scaling: 1.0, share: 0.01 },
    { tier: 24, scaling: 1.25, share: 0.01 },
    { tier: 32, scaling: 1.5, share: 0.6 },
    { tier: 48, scaling: 2.0, share: 0.38 },
  ];
  const core = coverageCore(flipped, 0.9);
  assert.deepEqual(core.keep, [32, 48]);
  assert.equal(core.coverage, 0.98);
  const p = buildIconPlan({ scalingDistribution: flipped, volumeTargetMiB: 120 });
  assert.deepEqual(p.retention.keepTiers, [32, 48]);
  assert.deepEqual(p.retention.cutTiers, [16, 24]);
});

test('模糊度模型：放大才有模糊，曲线参数确定，缩小为 0', () => {
  assert.ok(Math.abs(blurSeverityForUpscale(32, 24) - 2 / 3) < 1e-9);
  assert.equal(blurSeverityForUpscale(48, 24), 1); // 2× 放大超过满模糊阈值
  assert.equal(blurSeverityForUpscale(16, 24), 0); // 用更大档缩小显示，清晰
  assert.equal(blurSeverityForUpscale(24, 24), 0);
  assert.throws(() => blurSeverityForUpscale(32, 24, 0), RangeError);
});

test('nearestTier 距离最近且等距取小档', () => {
  assert.equal(nearestTier(32, [16, 24]), 24);
  assert.equal(nearestTier(48, [16, 24]), 24);
  assert.equal(nearestTier(20, [16, 24]), 16);
  assert.throws(() => nearestTier(32, []), RangeError);
});

test('Δ 判据手算：32 档省 8 MiB、代价 1.6 MiB、Δ=+6.4 → 该裁', () => {
  const r = evaluateTierCut({
    tier: 32,
    unitBytes: 512 * 1024,
    userShare: 0.06,
    blurSeverity: 2 / 3,
    harmWeightBytes: 40 * MIB,
  });
  assert.equal(r.savingsBytes, 8 * MIB);
  assert.ok(Math.abs(r.harm - 0.04) < 1e-9);
  assert.ok(Math.abs(r.costMiB - 1.6) < 1e-9);
  assert.ok(Math.abs(r.deltaMiB - 6.4) < 1e-6);
  assert.equal(r.shouldCut, true);
  assert.equal(r.breakEvenWeightMiB, 200); // 临界估值 W*=200 MiB，实际 W=40 远低于它
});

test('Δ 判据手算：48 档省 26 MiB、代价 0.8 MiB、Δ=+25.2 → 该裁', () => {
  const r = evaluateTierCut({
    tier: 48,
    unitBytes: 1664 * 1024,
    userShare: 0.02,
    blurSeverity: 1,
    harmWeightBytes: 40 * MIB,
  });
  assert.equal(r.savingsBytes, 26 * MIB);
  assert.equal(r.harm, 0.02);
  assert.ok(Math.abs(r.costMiB - 0.8) < 1e-9);
  assert.ok(Math.abs(r.deltaMiB - 25.2) < 1e-6);
  assert.equal(r.shouldCut, true);
  assert.equal(r.breakEvenWeightMiB, 1300);
});

test('Δ=0 为保守边界：差值不大于 0 时不裁', () => {
  // 用二进制可精确表示的数构造 Δ 恰为 0：savings=1024×1，harm=0.5×0.5=0.25，
  // W=4096 时 cost=4096×0.25=1024=savings，delta 严格为 0。
  const exactZero = evaluateTierCut({
    tier: 32,
    fileCount: 1,
    unitBytes: 1024,
    userShare: 0.5,
    blurSeverity: 0.5,
    harmWeightBytes: 4096,
  });
  assert.equal(exactZero.deltaBytes, 0);
  assert.equal(exactZero.shouldCut, false);
  // W 高于临界值 → Δ<0 → 不裁
  const negative = evaluateTierCut({
    tier: 32,
    unitBytes: 512 * 1024,
    userShare: 0.06,
    blurSeverity: 2 / 3,
    harmWeightBytes: 400 * MIB,
  });
  assert.ok(negative.deltaBytes < 0);
  assert.equal(negative.shouldCut, false);
});

test('Δ 判据拒绝非法参数', () => {
  const base = { unitBytes: 1024, userShare: 0.1, blurSeverity: 0.5 };
  assert.throws(() => evaluateTierCut({ ...base, tier: 0 }), RangeError);
  assert.throws(() => evaluateTierCut({ ...base, tier: 16, unitBytes: 0 }), RangeError);
  assert.throws(() => evaluateTierCut({ ...base, tier: 16, userShare: 1.5 }), RangeError);
  assert.throws(() => evaluateTierCut({ ...base, tier: 16, blurSeverity: -0.1 }), RangeError);
  assert.throws(() => evaluateTierCut({ ...base, tier: 16, harmWeightBytes: 0 }), RangeError);
});

test('主决策结论：保留 16/24、裁剪 32/48，被裁档进入按需下载', () => {
  assert.deepEqual(plan.retention.keepTiers, [16, 24]);
  assert.deepEqual(plan.retention.cutTiers, [32, 48]);
  assert.deepEqual(plan.retention.onDemandTiers, [32, 48]);
  assert.equal(plan.retention.coverageKept, 0.92);
  assert.deepEqual(plan.criterion.map((c) => c.tier), [32, 48]);
  assert.ok(plan.criterion.every((c) => c.shouldCut));
  assert.deepEqual(plan.decisions.retention.keepTiers, [16, 24]);
  assert.deepEqual(plan.decisions.retention.cutTiers, [32, 48]);
});

test('压缩方案是无损栅格重编码、省三成，且不涉及矢量', () => {
  assert.equal(LOSSLESS_COMPRESSION.lossless, true);
  assert.equal(LOSSLESS_COMPRESSION.savingRatio, 0.3);
  assert.equal(LOSSLESS_COMPRESSION.afterRatio, 0.7);
  assert.match(LOSSLESS_COMPRESSION.scheme, /lossless/);
  assert.ok(!/vector|svg/i.test(LOSSLESS_COMPRESSION.scheme));
  assert.equal(plan.decisions.compression.savingRatio, 0.3);
});

test('体积估算：裁掉 34 MiB + 保留 6 MiB 压缩省 1.8 MiB → 120 − 34 − 1.8 = 84.2 MiB', () => {
  const v = estimatePackage({
    unitBytesByTier: STORY_INPUT.unitBytesByTier,
    keepTiers: [16, 24],
    cutTiers: [32, 48],
  });
  assert.equal(v.cutRawMiB, 34);
  assert.equal(v.keptRawMiB, 6);
  assert.equal(v.compressionSavingsMiB, 1.8);
  assert.equal(v.estimatedMiB, 84.2);
  assert.equal(plan.volume.estimatedMiB, 84.2);
});

test('体积目标核对：84.2 对 90 的偏差 6.44% ≤ 两成', () => {
  const t = evaluateVolumeTarget({ estimatedMiB: 84.2, targetMiB: 90, tolerance: 0.2 });
  assert.ok(Math.abs(t.errorPct - 6.4444) < 0.01);
  assert.equal(t.withinTolerance, true);
  assert.equal(t.meetsCeiling, true);
  assert.equal(plan.decisions.volumeTarget.withinTwentyPercent, true);
  assert.ok(plan.decisions.volumeTarget.errorPct <= 20);
});

test('两成容差边界：108 对 90 恰为 20% 仍算达标，109 不达标', () => {
  assert.equal(evaluateVolumeTarget({ estimatedMiB: 108, targetMiB: 90 }).withinTolerance, true);
  assert.equal(evaluateVolumeTarget({ estimatedMiB: 109, targetMiB: 90 }).withinTolerance, false);
  assert.throws(() => evaluateVolumeTarget({ estimatedMiB: 10, targetMiB: 0 }), RangeError);
});

test('取舍闸门：只压缩不裁剪只能到 108 MiB，不够 → 必须裁尺寸', () => {
  const g = plan.tradeoffGate;
  assert.equal(g.requiredReductionMiB, 30);
  assert.equal(g.compressionOnly.savingsMiB, 12);
  assert.equal(g.compressionOnly.estimatedMiB, 108);
  assert.equal(g.compressionOnly.meetsTargetCeiling, false);
  assert.equal(g.conclusion, 'compression-alone-insufficient');
});

test('确定性：同一份缩放数据算两次，计划完全一致', () => {
  const a = buildIconPlan();
  const b = buildIconPlan();
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('确定性：分布行乱序、对象键顺序无关，给出同样的裁剪结果', () => {
  // 固定逆序输入（不是随机洗牌）：引擎的排序管线必须与行顺序无关。
  const shuffled = [...STORY_INPUT.scalingDistribution].reverse();
  const p1 = buildIconPlan(STORY_INPUT);
  const p2 = buildIconPlan({ scalingDistribution: shuffled });
  assert.deepEqual(p2.decisions.retention, p1.decisions.retention);
  assert.deepEqual(p2.criterion.map((c) => [c.tier, c.deltaBytes]), p1.criterion.map((c) => [c.tier, c.deltaBytes]));
  assert.equal(p2.retention.cutTiers.join(','), '32,48');
  // 逆序输入得到的完整计划与标准输入逐字段一致（输出已按档位排序）
  assert.deepEqual(p2, p1);
});

test('非法缩放数据被拒绝而不是静默给出错误裁剪', () => {
  assert.throws(() => normalizeDistribution([{ tier: 16, share: 0.5 }, { tier: 24, share: 0.3 }]), /合计/);
  assert.throws(() => normalizeDistribution([{ tier: 16, share: 1.2 }]), RangeError);
  assert.throws(() => normalizeDistribution([{ tier: 16, share: 0.5 }, { tier: 16, share: 0.5 }]), /重复/);
  assert.throws(() => coverageCore(STORY_INPUT.scalingDistribution, 1.5), RangeError);
  assert.throws(() => buildIconPlan({ unitBytesByTier: { 16: 0 } }), RangeError);
  assert.throws(
    () => buildIconPlan({ tiers: [16, 24], scalingDistribution: STORY_INPUT.scalingDistribution }),
    /不在资源尺寸集合/,
  );
});

test('按需下载服务：150% 用户的 32 档首次下载、再次命中缓存，16 档直接走包', async () => {
  const downloads = [];
  const svc = createOnDemandIconService({
    bundledTiers: [16, 24],
    load: async ({ key, tier }) => {
      downloads.push(key);
      return { key, tier, bytes: 512 * 1024, format: 'png' };
    },
  });
  const need32 = tierForScaling(1.5);
  assert.equal(need32.tier, 32);
  const first = await svc.requestIcon({ tier: need32.tier, state: 'warning', variant: 'normal' });
  assert.equal(first.source, 'on-demand');
  assert.equal(first.downloaded, true);
  assert.equal(first.cached, false);
  const second = await svc.requestIcon({ tier: 32, state: 'warning', variant: 'normal' });
  assert.equal(second.source, 'on-demand');
  assert.equal(second.cached, true);
  assert.equal(second.downloaded, false);
  assert.equal(svc.fetchCount(), 1);
  assert.deepEqual(svc.fetchedKeys(), ['warning/32/normal']);

  const bundled = await svc.requestIcon({ tier: 16, state: 'idle', variant: 'normal' });
  assert.equal(bundled.source, 'bundle');
  assert.equal(svc.fetchCount(), 1); // 包内档不触发下载
});

test('按需下载覆盖八个状态：150% 下 8 个 32px 状态图标各取一次，重复请求零下载', async () => {
  const svc = createOnDemandIconService({
    bundledTiers: [16, 24],
    load: async ({ key }) => ({ key, bytes: 1 }),
  });
  for (const state of ICON_STATES) {
    const r1 = await svc.requestIcon({ tier: 32, state, variant: 'hidpi' });
    assert.equal(r1.downloaded, true);
    const r2 = await svc.requestIcon({ tier: 32, state, variant: 'hidpi' });
    assert.equal(r2.cached, true);
  }
  assert.equal(svc.fetchCount(), 8);
  assert.equal(svc.cacheSize(), 8);
});

test('按需服务缺少 loader 时对未打包档明确报错', async () => {
  const svc = createOnDemandIconService({ bundledTiers: [16] });
  await assert.rejects(() => svc.requestIcon({ tier: 32 }), /load|按需加载器/);
  // 包内档不依赖 loader，仍可正常返回
  const bundled = await svc.requestIcon({ tier: 16 });
  assert.equal(bundled.source, 'bundle');
});
