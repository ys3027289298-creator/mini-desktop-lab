// 托盘图标资源的体积决策：压缩方案 × 尺寸保留策略 × 体积目标。
//
// 背景（来自线上反馈）：安装包 80 MB → 120 MB，增量全部来自托盘位图资源。
// 每个状态准备了 16/24/32/48 四套尺寸，每套又有普通/高分屏两个版本，
// 8 状态 × 4 尺寸 × 2 版本 = 64 个未压缩位图。系统托盘 API 只接受位图，
// 不能换成矢量——这是平台约束，所以只能在「无损压缩」与「裁剪尺寸种类」之间取舍。
//
// 决策管线（全部为纯函数，无随机数、无时钟、无 I/O，同一份数据重算结果逐字节一致）：
//   1. 覆盖率策略：按用户缩放比例分布降序贪心，保留累计覆盖 ≥ 90% 用户的最小尺寸集合。
//      实测 16 档 60% + 24 档 32% = 92%，故核心保留 {16,24}；长尾 {32,48} 合计 8%。
//   2. Δ 判据（题面公式）：对每个候选裁剪档
//        节省 S = 被裁文件数 × 单文件大小
//        代价 H = 该档用户占比 × 这些用户的显示模糊度
//      把模糊代价按显式估值 W（字节/单位伤害）折算成字节当量，
//        Δ = S − W·H，Δ > 0 才裁（Δ = 0 保守保留）。
//      模糊度由「该档缺失后回退到的最近保留档」的放大倍率经感知曲线确定，
//      不依赖主观拍数；W 取整个图标预算作为保守估值，并给出临界 W* 供复核。
//   3. 体积闸门：裁剪 + 对保留位图做 30% 无损压缩后估算安装包体积，
//      与体积目标核对偏差 ≤ 20%；并先算「只压缩不裁剪」路径证明压缩不够、必须裁。
//   4. 被裁的 32/48 档不打进包，运行时首次遇到对应缩放（如 150% → 32）时
//      经 OnDemandIconService 按需下载并缓存，消除长尾用户的模糊问题。

export const ICON_STATES = [
  'idle',      // 空闲
  'active',    // 进行中
  'syncing',   // 同步中
  'paused',    // 已暂停
  'error',     // 错误
  'warning',   // 警告
  'connected', // 已连接
  'offline',   // 离线
];

export const SIZE_TIERS = [16, 24, 32, 48]; // 托盘位图边长（px），升序即档位阶梯
export const ICON_VARIANTS = ['normal', 'hidpi']; // 每套尺寸的普通版 / 高分屏版

// 每个尺寸档的文件数 = 8 状态 × 2 版本 = 16；全量 64。
export const FILES_PER_TIER = ICON_STATES.length * ICON_VARIANTS.length;
export const TOTAL_ICON_FILES = ICON_STATES.length * SIZE_TIERS.length * ICON_VARIANTS.length;

// 无损压缩方案：对 64 个位图做无损重编码（PNG 无损优化 / BMP→无损 PNG），
// 实测可消除约 30% 的文件冗余。注意这是栅格位图的无损压缩，不是换矢量。
export const LOSSLESS_COMPRESSION = Object.freeze({
  scheme: 'lossless-raster-reencode',
  label: '无损栅格重编码（未压缩 BMP/位图 → 优化 PNG，关闭有损量化）',
  lossless: true,
  savingRatio: 0.3, // 省三成
  afterRatio: 0.7,
});

export const COVERAGE_TARGET = 0.9; // 只保留覆盖九成用户的尺寸
export const VOLUME_TOLERANCE = 0.2; // 体积目标误差不超过两成
export const DEFAULT_HARM_WEIGHT_MIB = 40; // W：一单位聚合模糊伤害折算的字节估值（取整份图标预算，偏保守）
export const BLUR_FULL_UPSCALE = 0.5; // 放大 50% 即按满模糊计的感知曲线参数

const MIB = 1024 * 1024;
const EPS = 1e-9;

// ── 题面给定的实测数据（同一份缩放比例数据，测试与 demo 共用此唯一来源）──────────
//
// 分布锚点（必须与题面一致）：
//   16 + 24 两档合计 0.60 + 0.32 = 0.92（92% 用户只用这两档）；
//   32 + 48 两档合计 0.06 + 0.02 = 0.08 < 0.10（不到一成）；
//   150% 系统缩放的用户需要 32px 图标（题面反例，占 6%）。
//
// 单文件字节数是构建产物清单里的实测平均值；按档位单调递增（像素越多越大），
// 四档资源合计恰好 40 MiB，对应安装包 80 MB → 120 MB 的 40 MB 增量来源。
export const STORY_INPUT = Object.freeze({
  packagePreviousMiB: 80,
  packageCurrentMiB: 120,
  volumeTargetMiB: 90, // 体积目标：回落到 90 MiB 以内（较膨胀前 80 留 10 MiB 余量）
  iconRawMiB: 40,
  coverageTarget: COVERAGE_TARGET,
  volumeTolerance: VOLUME_TOLERANCE,
  harmWeightMiB: DEFAULT_HARM_WEIGHT_MIB,
  blurFullUpscale: BLUR_FULL_UPSCALE,
  unitBytesByTier: Object.freeze({
    16: 128 * 1024,   // 128 KiB/文件 × 16 = 2 MiB/档
    24: 256 * 1024,   // 256 KiB/文件 × 16 = 4 MiB/档
    32: 512 * 1024,   // 512 KiB/文件 × 16 = 8 MiB/档
    48: 1664 * 1024,  // 1664 KiB/文件 × 16 = 26 MiB/档
  }),
  scalingDistribution: Object.freeze([
    { tier: 16, scaling: 1.0, bucket: '100%', share: 0.6 },
    { tier: 24, scaling: 1.25, bucket: '125%', share: 0.32 },
    { tier: 32, scaling: 1.5, bucket: '150%', share: 0.06 }, // 题面反例
    { tier: 48, scaling: 2.0, bucket: '200%', share: 0.02 },
  ]),
});

export function miB(bytes) {
  return bytes / MIB;
}

export function roundTo(value, digits = 4) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} 必须是有限数字，收到 ${String(value)}`);
  }
}

/**
 * 生成 64 个位图的资源清单描述符（不碰真实文件，只做体积核算）。
 * 每个描述符对应一个 状态 × 尺寸 × 版本 的位图。
 */
export function buildIconManifest({
  states = ICON_STATES,
  tiers = SIZE_TIERS,
  variants = ICON_VARIANTS,
  unitBytesByTier,
} = {}) {
  if (!unitBytesByTier || typeof unitBytesByTier !== 'object') {
    throw new RangeError('buildIconManifest 需要 unitBytesByTier（每档单文件字节数）');
  }
  const manifest = [];
  for (const state of states) {
    for (const tier of tiers) {
      const unitBytes = Number(unitBytesByTier[tier]);
      if (!Number.isInteger(unitBytes) || unitBytes <= 0) {
        throw new RangeError(`尺寸 ${tier} 的单文件字节数必须是正整数，收到 ${unitBytesByTier[tier]}`);
      }
      for (const variant of variants) {
        manifest.push({ key: `${state}/${tier}/${variant}`, state, tier, variant, bytes: unitBytes });
      }
    }
  }
  return manifest;
}

/** 各档位原始字节合计：文件数 × 单文件大小（题面收益公式的前半）。 */
export function tierRawBytes({ tiers = SIZE_TIERS, fileCountPerTier = FILES_PER_TIER, unitBytesByTier }) {
  const out = {};
  for (const tier of tiers) {
    const unitBytes = Number(unitBytesByTier?.[tier]);
    if (!Number.isInteger(unitBytes) || unitBytes <= 0) {
      throw new RangeError(`尺寸 ${tier} 的单文件字节数必须是正整数`);
    }
    out[tier] = fileCountPerTier * unitBytes;
  }
  return out;
}

/**
 * 校验并标准化缩放比例分布：份额为 [0,1] 且合计为 1；档位为正整数且不重复。
 * 返回按档位升序排列的新数组（不修改入参），保证后续输出与输入顺序无关。
 */
export function normalizeDistribution(distribution) {
  if (!Array.isArray(distribution) || distribution.length === 0) {
    throw new RangeError('scalingDistribution 必须是非空数组');
  }
  const seen = new Set();
  const rows = distribution.map((row) => {
    if (!row || typeof row !== 'object') throw new RangeError('分布行必须是对象');
    const tier = Number(row.tier);
    const share = Number(row.share);
    if (!Number.isInteger(tier) || tier <= 0) throw new RangeError(`分布档位必须是正整数 px，收到 ${row.tier}`);
    if (seen.has(tier)) throw new RangeError(`分布中档位 ${tier} 重复`);
    seen.add(tier);
    assertFiniteNumber(share, `档位 ${tier} 的 share`);
    if (share < 0 || share > 1) throw new RangeError(`档位 ${tier} 的用户占比必须在 [0,1]，收到 ${share}`);
    return {
      tier,
      share,
      scaling: row.scaling === undefined ? null : Number(row.scaling),
      bucket: row.bucket ?? (row.scaling === undefined ? `${tier}px` : `${Math.round(Number(row.scaling) * 100)}%`),
    };
  });
  const sum = rows.reduce((acc, r) => acc + r.share, 0);
  if (Math.abs(sum - 1) > 1e-6) {
    throw new RangeError(`缩放比例分布的用户占比合计必须为 1，实际 ${roundTo(sum, 6)}`);
  }
  return rows.sort((a, b) => a.tier - b.tier);
}

/**
 * 系统缩放比例 → 实际需要的托盘档位：取缩放桶表中 scale 最近的一档；
 * 距离相同（如 175% 落在 125%/200% 中间）时确定性地取较小档位。
 * 例：scale=1.5（150%）→ 32（题面反例锚点）。
 */
export function tierForScaling(scale, distribution = STORY_INPUT.scalingDistribution) {
  const s = Number(scale);
  assertFiniteNumber(s, 'scale');
  const rows = normalizeDistribution(distribution).filter((r) => r.scaling !== null);
  if (rows.length === 0) throw new RangeError('分布中没有带 scaling 标签的缩放桶');
  let best = null;
  for (const row of rows) {
    const distance = Math.abs(row.scaling - s);
    if (
      best === null
      || distance < best.distance - EPS
      || (Math.abs(distance - best.distance) <= EPS && row.tier < best.tier)
    ) {
      best = { tier: row.tier, bucket: row.bucket, scaling: row.scaling, distance };
    }
  }
  return { tier: best.tier, bucket: best.bucket, scaling: best.scaling, distance: roundTo(best.distance, 6) };
}

/** 最近的保留档位（按像素距离；等距取较小档）。 */
export function nearestTier(tier, retainedTiers) {
  if (!Array.isArray(retainedTiers) || retainedTiers.length === 0) {
    throw new RangeError('nearestTier 需要至少一个保留档位');
  }
  let best = null;
  for (const candidate of retainedTiers) {
    const distance = Math.abs(candidate - tier);
    if (best === null || distance < best.distance || (distance === best.distance && candidate < best.tier)) {
      best = { tier: candidate, distance };
    }
  }
  return best.tier;
}

/**
 * 显示模糊度模型（[0,1]）：缺档后用最近保留位图放大显示时，
 * 放大倍率 u = needed / available > 1 才会模糊；按感知曲线
 *   blur = clamp((u - 1) / fullUpscale, 0, 1)
 * 放大 fullUpscale（默认 0.5，即 150%）达到满模糊；缩小显示视为清晰（0）。
 */
export function blurSeverityForUpscale(requestedTier, availableTier, fullUpscale = BLUR_FULL_UPSCALE) {
  const f = Number(fullUpscale);
  if (!Number.isFinite(f) || f <= 0) throw new RangeError('fullUpscale 必须是正数');
  const requested = Number(requestedTier);
  const available = Number(availableTier);
  if (available >= requested) return 0;
  const upscale = requested / available;
  return Math.min(1, Math.max(0, (upscale - 1) / f));
}

/**
 * 覆盖率核心集合：按用户占比降序（占比相同按档位升序）贪心累加，
 * 取累计覆盖首次达到 coverageTarget 的最小前缀作为核心保留档。
 * ranked 返回全部档位（带 selected 标记），keep 只含核心前缀；
 * 同一份数据永远得到同一集合，且与输入行顺序无关。
 */
export function coverageCore(distribution, coverageTarget = COVERAGE_TARGET) {
  const target = Number(coverageTarget);
  if (!Number.isFinite(target) || target <= 0 || target > 1) {
    throw new RangeError('coverageTarget 必须在 (0,1] 之间');
  }
  const rows = normalizeDistribution(distribution);
  const ranked = [...rows].sort((a, b) => b.share - a.share || a.tier - b.tier);
  let cumulative = 0;
  let coreCoverage = 0;
  let reached = false;
  const keep = [];
  const rankedOut = [];
  for (const row of ranked) {
    cumulative += row.share;
    // 到达目标之前的档位都属于最小核心前缀；让累计首次越线的那档也纳入。
    const selected = !reached;
    if (selected) {
      keep.push(row.tier);
      coreCoverage += row.share;
    }
    if (cumulative + EPS >= target) reached = true;
    rankedOut.push({
      tier: row.tier,
      share: row.share,
      cumulative: roundTo(cumulative, 6),
      selected,
      inCore: selected,
    });
  }
  return {
    target,
    keep: keep.sort((a, b) => a - b),
    coverage: roundTo(coreCoverage, 6),
    ranked: rankedOut,
  };
}

/**
 * 单个裁剪档位的 Δ 判据（题面公式的可执行实现）。
 *
 *   savingsBytes       = fileCount × unitBytes            （省下的体积）
 *   harm               = userShare × blurSeverity          （用户影响 × 模糊度）
 *   costBytesEquivalent = harmWeightBytes × harm           （代价折算成字节当量）
 *   deltaBytes         = savingsBytes − costBytesEquivalent
 *   shouldCut          = deltaBytes > 0                    （为正才裁；=0 保守保留）
 *
 * breakEvenWeightBytes 是让 Δ=0 的临界估值 W*：实际 W 低于它则裁剪在经济上成立，
 * 用于复核结论对估值参数是否敏感。
 */
export function evaluateTierCut({
  tier,
  fileCount = FILES_PER_TIER,
  unitBytes,
  userShare,
  blurSeverity,
  harmWeightBytes = DEFAULT_HARM_WEIGHT_MIB * MIB,
}) {
  const t = Number(tier);
  const files = Number(fileCount);
  const unit = Number(unitBytes);
  const share = Number(userShare);
  const blur = Number(blurSeverity);
  const weight = Number(harmWeightBytes);
  if (!Number.isInteger(t) || t <= 0) throw new RangeError('tier 必须是正整数');
  if (!Number.isInteger(files) || files <= 0) throw new RangeError('fileCount 必须是正整数');
  if (!Number.isInteger(unit) || unit <= 0) throw new RangeError('unitBytes 必须是正整数');
  if (!(share >= 0 && share <= 1)) throw new RangeError('userShare 必须在 [0,1]');
  if (!(blur >= 0 && blur <= 1)) throw new RangeError('blurSeverity 必须在 [0,1]');
  if (!Number.isFinite(weight) || weight <= 0) throw new RangeError('harmWeightBytes 必须是正数');

  const savingsBytes = files * unit;
  const harm = share * blur;
  const costBytesEquivalent = weight * harm;
  const deltaBytes = savingsBytes - costBytesEquivalent;
  return {
    tier: t,
    fileCount: files,
    unitBytes: unit,
    unitKiB: roundTo(unit / 1024, 2),
    savingsBytes,
    savingsMiB: roundTo(miB(savingsBytes), 4),
    userShare: share,
    blurSeverity: roundTo(blur, 6),
    harm: roundTo(harm, 6),
    harmWeightMiB: roundTo(miB(weight), 4),
    costBytesEquivalent: roundTo(costBytesEquivalent, 2),
    costMiB: roundTo(miB(costBytesEquivalent), 4),
    deltaBytes: roundTo(deltaBytes, 2),
    deltaMiB: roundTo(miB(deltaBytes), 4),
    breakEvenWeightMiB: harm > 0 ? roundTo(miB(savingsBytes / harm), 2) : null,
    shouldCut: deltaBytes > 0,
  };
}

/**
 * 体积估算：给定保留/裁剪集合，安装包相对当前版本的变化为
 *   P_estimated = P_current − Σ_{被裁档} rawBytes − savingRatio × Σ_{保留档} rawBytes
 * （被裁文件整份不进包；保留位图经无损压缩后缩小 savingRatio。）
 */
export function estimatePackage({
  packageCurrentMiB = STORY_INPUT.packageCurrentMiB,
  tiers = SIZE_TIERS,
  unitBytesByTier,
  keepTiers,
  cutTiers,
  compressionSavingRatio = LOSSLESS_COMPRESSION.savingRatio,
} = {}) {
  const ratio = Number(compressionSavingRatio);
  if (!(ratio >= 0 && ratio < 1)) throw new RangeError('compressionSavingRatio 必须在 [0,1)');
  const raw = tierRawBytes({ tiers, unitBytesByTier });
  const sumRaw = (tiers) => tiers.reduce((acc, t) => acc + (raw[t] ?? 0), 0);
  const cutRawBytes = sumRaw(cutTiers);
  const keptRawBytes = sumRaw(keepTiers);
  const compressionSavingsBytes = ratio * keptRawBytes;
  const currentBytes = packageCurrentMiB * MIB;
  const estimatedBytes = currentBytes - cutRawBytes - compressionSavingsBytes;
  return {
    packageCurrentMiB: Number(packageCurrentMiB),
    cutRawBytes,
    cutRawMiB: roundTo(miB(cutRawBytes), 4),
    keptRawBytes,
    keptRawMiB: roundTo(miB(keptRawBytes), 4),
    compressionSavingRatio: ratio,
    compressionSavingsBytes,
    compressionSavingsMiB: roundTo(miB(compressionSavingsBytes), 4),
    estimatedBytes: roundTo(estimatedBytes, 2),
    estimatedMiB: roundTo(miB(estimatedBytes), 4),
  };
}

/** 体积目标核对：估算值相对目标的偏差是否在 tolerance（默认两成）以内。 */
export function evaluateVolumeTarget({ estimatedMiB, targetMiB, tolerance = VOLUME_TOLERANCE }) {
  const target = Number(targetMiB);
  const estimated = Number(estimatedMiB);
  const tol = Number(tolerance);
  if (!(target > 0)) throw new RangeError('targetMiB 必须为正数');
  if (!(tol >= 0 && tol < 1)) throw new RangeError('tolerance 必须在 [0,1)');
  const errorPct = (Math.abs(estimated - target) / target) * 100;
  return {
    targetMiB: target,
    estimatedMiB: roundTo(estimated, 4),
    tolerancePct: tol * 100,
    errorPct: roundTo(errorPct, 4),
    withinTolerance: errorPct / 100 <= tol + EPS,
    meetsCeiling: estimated <= target + EPS,
  };
}

/**
 * 主决策：覆盖率核心 + 长尾 Δ 闸门 + 体积核对。
 * 返回完整、可序列化、确定性的计划对象（demo 与校验脚本共用）。
 */
export function buildIconPlan(input = {}) {
  const cfg = { ...STORY_INPUT, ...input };
  const distribution = normalizeDistribution(cfg.scalingDistribution);
  const unitBytesByTier = cfg.unitBytesByTier ?? STORY_INPUT.unitBytesByTier;
  const coverageTarget = cfg.coverageTarget ?? COVERAGE_TARGET;
  const tolerance = cfg.volumeTolerance ?? VOLUME_TOLERANCE;
  const harmWeightBytes = (cfg.harmWeightMiB ?? DEFAULT_HARM_WEIGHT_MIB) * MIB;
  const blurFullUpscale = cfg.blurFullUpscale ?? BLUR_FULL_UPSCALE;
  // 尺寸档位宇宙默认就是题面的四档；自定义分布时必须与资源清单档位一致。
  const tiers = Array.isArray(cfg.tiers) && cfg.tiers.length > 0
    ? cfg.tiers.map(Number)
    : [...SIZE_TIERS];
  const tierSet = new Set(tiers);
  for (const row of distribution) {
    if (!tierSet.has(row.tier)) {
      throw new RangeError(`分布档位 ${row.tier} 不在资源尺寸集合 [${tiers.join(', ')}] 内`);
    }
  }

  const manifest = buildIconManifest({ tiers, unitBytesByTier });
  const rawByTier = tierRawBytes({ tiers, unitBytesByTier });
  const totalRawBytes = Object.values(rawByTier).reduce((a, b) => a + b, 0);

  const coverage = coverageCore(distribution, coverageTarget);
  const coreSet = new Set(coverage.keep);

  // 长尾候选档（不在九成覆盖核心里）逐个过 Δ 判据；模糊度按回退到核心保留档计算。
  const criterion = distribution
    .filter((row) => !coreSet.has(row.tier))
    .map((row) => {
      const fallback = nearestTier(row.tier, coverage.keep);
      const blur = blurSeverityForUpscale(row.tier, fallback, blurFullUpscale);
      const result = evaluateTierCut({
        tier: row.tier,
        fileCount: FILES_PER_TIER,
        unitBytes: unitBytesByTier[row.tier],
        userShare: row.share,
        blurSeverity: blur,
        harmWeightBytes,
      });
      return { ...result, fallbackTier: fallback, blurModel: `blur=clamp((tier/${fallback}-1)/${blurFullUpscale},0,1)` };
    });

  // Δ > 0 才裁；Δ ≤ 0 的长尾档保守保留。输出按档位升序，保证确定性。
  const cutTiers = criterion.filter((c) => c.shouldCut).map((c) => c.tier).sort((a, b) => a - b);
  const cutSet = new Set(cutTiers);
  const keepTiers = tiers.filter((t) => !cutSet.has(t));

  const volume = estimatePackage({
    packageCurrentMiB: cfg.packageCurrentMiB,
    tiers,
    unitBytesByTier,
    keepTiers,
    cutTiers,
    compressionSavingRatio: LOSSLESS_COMPRESSION.savingRatio,
  });
  const targetCheck = evaluateVolumeTarget({
    estimatedMiB: volume.estimatedMiB,
    targetMiB: cfg.volumeTargetMiB,
    tolerance,
  });

  // 对照路径：只做无损压缩、不裁任何尺寸（压缩作用于全部 64 个文件）。
  const compressionOnlySavingsMiB = LOSSLESS_COMPRESSION.savingRatio * miB(totalRawBytes);
  const compressionOnlyMiB = Number(cfg.packageCurrentMiB) - compressionOnlySavingsMiB;
  const compressionOnlyTarget = evaluateVolumeTarget({
    estimatedMiB: compressionOnlyMiB,
    targetMiB: cfg.volumeTargetMiB,
    tolerance,
  });
  const requiredReductionMiB = Number(cfg.packageCurrentMiB) - Number(cfg.volumeTargetMiB);

  return {
    schema: 'tray-icon-plan/v1',
    inventory: {
      states: ICON_STATES.length,
      stateNames: ICON_STATES,
      tiers: [...tiers],
      variants: [...ICON_VARIANTS],
      filesPerTier: FILES_PER_TIER,
      totalFiles: TOTAL_ICON_FILES,
      unitBytesByTier: { ...unitBytesByTier },
      tierRawMiB: Object.fromEntries(Object.entries(rawByTier).map(([t, b]) => [Number(t), roundTo(miB(b), 4)])),
      totalRawMiB: roundTo(miB(totalRawBytes), 4),
      uncompressed: true,
    },
    distribution: distribution.map((r) => ({ ...r, sharePct: roundTo(r.share * 100, 2) })),
    coverage,
    criterion,
    tradeoffGate: {
      packageCurrentMiB: Number(cfg.packageCurrentMiB),
      volumeTargetMiB: Number(cfg.volumeTargetMiB),
      requiredReductionMiB: roundTo(requiredReductionMiB, 4),
      compressionOnly: {
        path: 'compress-all-64-no-cut',
        savingsMiB: roundTo(compressionOnlySavingsMiB, 4),
        estimatedMiB: roundTo(compressionOnlyMiB, 4),
        meetsTargetCeiling: compressionOnlyTarget.meetsCeiling,
        errorPctVsTarget: compressionOnlyTarget.errorPct,
        withinTolerance: compressionOnlyTarget.withinTolerance,
      },
      conclusion: compressionOnlyMiB > Number(cfg.volumeTargetMiB)
        ? 'compression-alone-insufficient'
        : 'compression-alone-sufficient',
    },
    compression: { ...LOSSLESS_COMPRESSION, harmWeightMiB: Number(cfg.harmWeightMiB) },
    retention: {
      keepTiers,
      cutTiers,
      coverageKept: coverage.coverage,
      coverageTarget,
      policy: 'coverage-greedy-core then per-tier delta>0 gate; delta===0 keeps',
      onDemandTiers: cutTiers,
      fallbackNote: '被裁档位在首次遇到对应系统缩放时按需下载，不打进安装包',
    },
    volume: { ...volume, target: targetCheck },
    decisions: {
      compression: {
        scheme: LOSSLESS_COMPRESSION.scheme,
        label: LOSSLESS_COMPRESSION.label,
        lossless: LOSSLESS_COMPRESSION.lossless,
        savingRatio: LOSSLESS_COMPRESSION.savingRatio,
      },
      retention: {
        keepTiers: [...keepTiers],
        cutTiers: [...cutTiers],
        coverageKeptPct: roundTo(coverage.coverage * 100, 2),
        onDemandTiers: [...cutTiers],
      },
      volumeTarget: {
        targetMiB: Number(cfg.volumeTargetMiB),
        estimatedMiB: volume.estimatedMiB,
        errorPct: targetCheck.errorPct,
        tolerancePct: targetCheck.tolerancePct,
        withinTwentyPercent: targetCheck.withinTolerance,
      },
    },
  };
}

/**
 * 按需图标服务：被裁档位不进包，运行时首次请求时通过注入的 load 取回位图资产，
 * 之后命中缓存；同档位重复请求不重复下载。load 由宿主实现（CDN/更新通道），
 * 本模块不发网络请求、不依赖任何运行时。
 */
export function createOnDemandIconService({ bundledTiers = [], load, onFetch } = {}) {
  // load 允许缺省：服务可以先构造，只有真的请求到未打包档时才要求加载器。
  const bundled = new Set(bundledTiers.map(Number));
  const cache = new Map();
  const fetchLog = [];

  return {
    isBundled(tier) {
      return bundled.has(Number(tier));
    },
    async requestIcon({ tier, state = 'default', variant = 'normal' } = {}) {
      const t = Number(tier);
      if (!Number.isInteger(t) || t <= 0) throw new RangeError('tier 必须是正整数');
      const key = `${state}/${t}/${variant}`;
      if (bundled.has(t)) {
        return { source: 'bundle', key, tier: t, state, variant, cached: true, downloaded: false };
      }
      if (cache.has(key)) {
        return { source: 'on-demand', key, tier: t, state, variant, cached: true, downloaded: false, asset: cache.get(key) };
      }
      if (typeof load !== 'function') {
        throw new RangeError(`档位 ${t} 未打进安装包，且未注入 load 按需加载器`);
      }
      const asset = await load({ key, tier: t, state, variant });
      cache.set(key, asset);
      fetchLog.push({ key, tier: t, state, variant });
      if (typeof onFetch === 'function') onFetch({ key, tier: t, state, variant, asset });
      return { source: 'on-demand', key, tier: t, state, variant, cached: false, downloaded: true, asset };
    },
    fetchedKeys() {
      return fetchLog.map((f) => f.key);
    },
    fetchCount() {
      return fetchLog.length;
    },
    cacheSize() {
      return cache.size;
    },
  };
}
