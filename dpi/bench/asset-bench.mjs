// 基准：线宽对齐策略的误差对比 + 图标资源方案体积对比。
// 运行：node dpi/bench/asset-bench.mjs
// 输出 JSON；纯计算，两次运行逐字相同。

import { roundingBench } from '../src/line-align.mjs';
import {
  buildAssetPlan, densityCoverage, iconSetBytes, DEFAULT_ICONS, DEFAULT_BUDGET_BYTES,
  COMMON_SCALES, EXTENDED_SCALES,
} from '../src/asset-plan.mjs';

export function report() {
  const lines = roundingBench();
  const coverage = densityCoverage();
  const plan = buildAssetPlan(DEFAULT_ICONS, { budgetBytes: DEFAULT_BUDGET_BYTES });
  // 对照实现「每个比例一套位图」：常用五档各一套，不做矢量。
  const perScaleBytes = iconSetBytes(DEFAULT_ICONS, { mode: 'bitmap-only', logicalPx: 16, densities: COMMON_SCALES });
  return {
    lineWidth: lines.report,
    density: {
      densities: coverage.densities,
      commonScales: coverage.rows.map((r) => r.scale),
      upscaledScales: coverage.upscaledScales,
      maxBlur: coverage.maxBlur,
    },
    extended: {
      scales: EXTENDED_SCALES,
      upscaleRate: +densityCoverage([1, 2], EXTENDED_SCALES).upscaleRate.toFixed(4),
    },
    assets: {
      decisions: plan.decisions.map((d) => ({
        id: d.id,
        representation: d.representation,
        detailRetention: d.detailRetention,
      })),
      bytesFromPlan: plan.bytes,
      perScaleBytes,
      perScaleToHybridRatio: +(perScaleBytes / plan.bytes.hybrid).toFixed(4),
      vectorOnlyToHybridRatio: +(plan.bytes.vectorOnly / plan.bytes.hybrid).toFixed(4),
      savingsVsBitmapOnly: +plan.savingsVsBitmapOnly.toFixed(4),
      budgetBytes: plan.budgetBytes,
      budgetError: +plan.budgetError.toFixed(4),
      withinBudget: plan.withinBudget,
    },
    scalesConsidered: COMMON_SCALES,
  };
}

if (process.argv[1] && process.argv[1].endsWith('asset-bench.mjs')) {
  console.log(JSON.stringify(report(), null, 2));
}
