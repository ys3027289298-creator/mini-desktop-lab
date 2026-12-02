// i18n 量化基准：扫描器计数、宽度膨胀实测、热切换耗时公式 vs 实测、
// 运行时查表(A) vs 构建期独立产物(B) 的体积/切换耗时对照。
// 运行：node i18n/bench/bench.mjs  →  写出同目录 results.json
// 计时数值随机器波动，量级与排序稳定；结论里的锚点系数（15%、1.30）来自任务口径，
// 本脚本用夹具实测核对其误差是否在两成以内。

import { writeFileSync, mkdtempSync, rmSync, writeFileSync as writeFile, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import { scanProject, renderScanReport } from '../src/scan.mjs';
import { createI18nStore, measurePerRender, median, switchCost, chooseUpdateStrategy } from '../src/store.mjs';
import { compareImplementations, pickImplementation } from '../src/compare.mjs';
import { meanWidthRatio, auditButtons, summarizeAudit, formatDate, iconFlip, layoutRules } from '../src/i18n.mjs';
import { bundles, buttonKeys } from '../fixtures/app/src/i18n/table.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtureApp = join(__dirname, '..', 'fixtures', 'app');
const locales = ['zh-CN', 'en', 'de', 'fr', 'ar-SA'];
const keys = Object.keys(bundles['zh-CN']);
const VARS = { count: 5, page: 2, pages: 8, name: '文档', seconds: 30, version: '1.0.0' };
const N_REFS = 240; // 一个典型窗口里同时引用的文案数

const relErr = (measured, anchor) => Math.abs(measured - anchor) / anchor;
const within20 = (measured, anchor) => relErr(measured, anchor) <= 0.2;

// ---------- 1) 未翻译字符串扫描 ----------
const scan = scanProject(fixtureApp);
const scanner = {
  filesScanned: scan.filesScanned,
  tableSites: scan.tableSites,
  translatedValues: scan.translatedValues,
  translationCallCount: scan.translationCallCount,
  hardcodedCount: scan.hardcodedCount,
  dynamicCount: scan.dynamicCount,
  hardcodedRatio: Number(scan.formulas.hardcodedRatio.toFixed(4)),
  dynamicShare: Number(scan.formulas.dynamicShare.toFixed(4)),
  missRateEstimate: Number(scan.formulas.missRateEstimate.toFixed(4)),
  duplicateHardcodedCount: scan.duplicateHardcoded.length,
  missingKeys: scan.missingKeys,
  unusedKeysCount: scan.unusedKeys.length,
  hardcoded: scan.hardcoded.map((h) => ({ file: h.file, line: h.line, text: h.text, matchesTableValue: h.matchesTableValue, tableKey: h.tableKey })),
  dynamic: scan.dynamic.map((d) => ({ file: d.file, line: d.line, kind: d.kind, text: d.text })),
};
console.log(renderScanReport(scan));

// ---------- 2) 布局：膨胀实测 + 旧/新按钮规则审计 ----------
const widthByLocale = {};
for (const loc of ['en', 'de', 'fr', 'ar-SA']) {
  widthByLocale[loc] = {
    all34Ratio: Number(meanWidthRatio(keys.map((k) => bundles['zh-CN'][k]), keys.map((k) => bundles[loc][k])).toFixed(3)),
    button12Ratio: Number(meanWidthRatio(buttonKeys.map((k) => bundles['zh-CN'][k]), buttonKeys.map((k) => bundles[loc][k])).toFixed(3)),
  };
}
const audit = {};
for (const loc of ['en', 'de', 'fr', 'ar-SA']) {
  const items = buttonKeys.map((id) => ({ id, zh: bundles['zh-CN'][id], text: bundles[loc][id] }));
  audit[loc] = {
    fixedZhTruncated: summarizeAudit(auditButtons(items, loc, { rule: 'fixed-zh' })).truncated,
    adaptiveTruncated: summarizeAudit(auditButtons(items, loc, { rule: 'adaptive' })).truncated,
    total: buttonKeys.length,
  };
}
const rtl = layoutRules('ar-SA');
const iconChecks = {
  backAr: iconFlip('back', 'ar-SA'),
  chevronLeftEn: iconFlip('chevron-left', 'en'),
  settingsAr: iconFlip('settings', 'ar-SA'),
  arrowRightAr: iconFlip('arrow-right', 'ar-SA'),
};
const dateAnchors = {
  zhCN: formatDate(new Date(2026, 11, 2), 'zh-CN'),
  enUS: formatDate(new Date(2026, 11, 2), 'en'),
  deDE: formatDate(new Date(2026, 11, 2), 'de'),
  frFR: formatDate(new Date(2026, 11, 2), 'fr'),
  arSA: formatDate(new Date(2026, 11, 2), 'ar-SA', { calendar: 'gregory' }),
  arSALatn: formatDate(new Date(2026, 11, 2), 'ar-SA', { calendar: 'gregory', numberingSystem: 'latn' }),
};
console.log('\n宽度比（相对中文，em 字宽模型）:', JSON.stringify(widthByLocale));
console.log('按钮截断数 旧规则/新规则:', JSON.stringify(audit));
console.log('日期锚点:', JSON.stringify(dateAnchors));

// ---------- 3) 响应式热切换 ----------
const store = createI18nStore({ bundles, locale: 'zh-CN', supported: locales });
const targets = Array.from({ length: N_REFS }, () => ({ textContent: '' }));
const bindingKey = (i) => keys[i % keys.length];
const bindings = targets.map((el, i) => store.bind(el, bindingKey(i), VARS));
if (store.listenerCount() !== N_REFS) throw new Error('绑定数应为 N_REFS');

// 单次「取词 + 插值 + 写节点」成本：按真实绑定渲染路径批量计时，取每次引用的均值
function timeBindingPass(rounds) {
  const t0 = performance.now();
  for (let r = 0; r < rounds; r += 1) {
    for (let i = 0; i < N_REFS; i += 1) {
      targets[i].textContent = store.t(bindingKey(i), VARS);
    }
  }
  return (performance.now() - t0) / (rounds * N_REFS); // ms / 单次重渲染
}
// 预热 + 正式测量
timeBindingPass(20);
const tRenderMs = timeBindingPass(200);
const formulaSwitchMs = switchCost({ refs: N_REFS, perRenderMs: tRenderMs });

// 端到端真实切换：setLocale 同步广播给 240 个绑定（交替语言保证每次都 changed）
const switchSequence = ['en', 'zh-CN', 'de', 'zh-CN', 'fr', 'zh-CN', 'ar-SA', 'zh-CN', 'en', 'zh-CN'];
const setLocaleSamples = [];
for (const loc of switchSequence) {
  const t0 = performance.now();
  const result = store.setLocale(loc);
  setLocaleSamples.push({ locale: loc, changed: result.changed, ms: Number((performance.now() - t0).toFixed(4)) });
}
const setLocaleMedianMs = Number(median(setLocaleSamples.map((s) => s.ms)).toFixed(4));
const allTargetsUpdated = targets.every((el) => el.textContent.length > 0);

// 细粒度取词微基准（仅取词，不含写节点），用于对照
const tOnly = measurePerRender((i) => store.t(keys[i % keys.length], VARS), { rounds: 500, warmup: 50 });

// 确定性：两套独立 store 按相同顺序切换，全量渲染必须逐条一致
function snapshotAll() {
  const s = createI18nStore({ bundles, locale: 'zh-CN', supported: locales });
  const out = {};
  for (const loc of locales) {
    s.setLocale(loc);
    out[loc] = keys.map((k) => s.t(k, VARS));
  }
  return out;
}
const deterministic = JSON.stringify(snapshotAll()) === JSON.stringify(snapshotAll())
  && store.t('settings') === store.t('settings');
console.log(`\n单次绑定重渲染 t_render=${(tRenderMs * 1000).toFixed(2)}µs；公式 T=N*t=${formulaSwitchMs.toFixed(3)}ms`);
console.log('setLocale 端到端样本:', JSON.stringify(setLocaleSamples), '中位', setLocaleMedianMs, 'ms');
console.log('确定性渲染:', deterministic);

// ---------- 4) A 运行时查表 vs B 构建期独立产物 ----------
const avgBytes = {};
for (const loc of locales) {
  const vals = keys.map((k) => Buffer.byteLength(bundles[loc][k], 'utf8'));
  avgBytes[loc] = vals.reduce((a, b) => a + b, 0) / vals.length;
}
const comparison = compareImplementations({
  locales, keys: keys.length, avgBytesPerKeyByLocale: avgBytes,
  runtimeBytes: 3500, compiledRuntimeBytes: 900, reloadOverheadMs: 200,
  refs: N_REFS, perRenderMs: tRenderMs,
});
const comparison120 = compareImplementations({
  locales, keys: 120, avgBytesPerKeyByLocale: avgBytes,
  runtimeBytes: 3500, compiledRuntimeBytes: 900, reloadOverheadMs: 200,
  refs: N_REFS, perRenderMs: tRenderMs,
});

// 真实产物落盘 + 读回解析计时（B 的加载/解析部分；reload 固定开销用模型参数）
const tmp = mkdtempSync(join(tmpdir(), 'i18n-bench-'));
const artifactLoad = [];
let runtimeBundleJsonBytes = 0;
try {
  const runtimePayload = JSON.stringify(bundles);
  runtimeBundleJsonBytes = Buffer.byteLength(runtimePayload, 'utf8');
  for (const loc of locales) {
    const file = join(tmp, `artifact-${loc.replace(/[^a-z0-9]/gi, '_')}.json`);
    const payload = JSON.stringify({ locale: loc, messages: bundles[loc] });
    writeFile(file, payload);
    const bytes = Buffer.byteLength(payload, 'utf8');
    const samples = [];
    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now();
      JSON.parse(readFileSync(file, 'utf8'));
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    artifactLoad.push({ locale: loc, artifactBytes: bytes, parseMedianMs: Number(samples[50].toFixed(5)) });
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// 默认体感预算：切换 ≤100ms、单载体积 ≤256KiB → A 胜（B 的 reload 就超 100ms）
const pickDefault = pickImplementation(comparison, { maxSwitchMs: 100, maxLoadBytes: 256 * 1024 });
// 严格体积预算（≤4KB）且放宽切换预算到 1s → B 单语产物入选
const pickSizeFirst = pickImplementation(comparison, { maxSwitchMs: 1000, maxLoadBytes: 4000 });

// ---------- 5) 切换频率取舍（阈值两侧各一个场景） ----------
const freqHigh = chooseUpdateStrategy({ switchesPerDay: 20, days: 365, refs: N_REFS, perRenderMs: tRenderMs });
const freqLow = chooseUpdateStrategy({ switchesPerDay: 0.05, days: 30, refs: N_REFS, perRenderMs: tRenderMs });

// ---------- 6) 三个结论的锚点核对（误差 ≤ 两成） ----------
const conclusions = {
  detection: {
    method: '静态词法扫描 + 翻译调用/表块交叉归类；动态拼接为结构性盲区',
    hardcodedRatio: scanner.hardcodedRatio,
    anchorHardcodedRatio: 0.15,
    relativeError: Number(relErr(scanner.hardcodedRatio, 0.15).toFixed(4)),
    within20pct: within20(scanner.hardcodedRatio, 0.15),
    missRateEstimate: scanner.missRateEstimate,
  },
  hotSwitch: {
    trigger: 'createI18nStore.setLocale → 同步通知全部 bind 订阅 → 各引用重取文案并写回节点',
    formula: 'T_switch = N_refs × t_render',
    refs: N_REFS,
    tRenderMs: Number(tRenderMs.toFixed(6)),
    formulaSwitchMs: Number(formulaSwitchMs.toFixed(4)),
    setLocaleMedianMs: setLocaleMedianMs,
    setLocaleSamplesMs: setLocaleSamples.map((s) => s.ms),
    frequencyDecisionHighFrequency: freqHigh.strategy,
    frequencyDecisionLowFrequency: freqLow.strategy,
    breakEvenSwitches: freqHigh.breakEvenSwitches,
  },
  layout: {
    rule: '中文设计宽 × expansionFactor(locale) 作为 min-width 预算；内容自适应增长；RTL 整体镜像且方向性图标翻转',
    englishExpansionRule: 1.3,
    measuredEnglishButtonRatio: widthByLocale.en.button12Ratio,
    relativeErrorVsAnchor: Number(relErr(widthByLocale.en.button12Ratio, 1.3).toFixed(4)),
    within20pct: within20(widthByLocale.en.button12Ratio, 1.3),
    enTruncatedOldRule: audit.en.fixedZhTruncated,
    enTruncatedAdaptive: audit.en.adaptiveTruncated,
    arTruncatedAdaptive: audit['ar-SA'].adaptiveTruncated,
    arDirection: rtl.direction,
    arIconBackFlip: iconChecks.backAr.flip,
    settingsIconNotFlippedInAr: iconChecks.settingsAr.flip === false,
    dateAnchorZhCN: dateAnchors.zhCN,
    dateAnchorEnUS: dateAnchors.enUS,
  },
  implementationChoice: {
    metrics: comparison.rows,
    ranking: comparison.ranking.map((r) => ({ id: r.id, score: Number(r.score.toFixed(4)) })),
    pickedDefault: pickDefault.picked,
    pickedSizeFirst: pickSizeFirst.picked,
    runtimeBundleJsonBytes: runtimeBundleJsonBytes,
    artifactLoad,
    comparison120Keys: {
      A_loadBytes: comparison120.runtime.loadBytes,
      A_switchTimeMs: Number(comparison120.runtime.switchTimeMs.toFixed(4)),
      B_maxArtifactBytes: comparison120.perLocale.loadBytes,
      B_switchTimeMs: Number(comparison120.perLocale.switchTimeMs.toFixed(2)),
    },
  },
  determinism: deterministic,
};

const results = {
  generatedBy: 'i18n/bench/bench.mjs',
  node: process.version,
  localeScale: { locales, keysPerLocale: keys.length, refs: N_REFS },
  scanner,
  widthByLocale,
  audit,
  dateAnchors,
  iconChecks,
  hotSwitch: {
    tOnlyMicro: { medianMs: Number(tOnly.medianMs.toFixed(6)), p95Ms: Number(tOnly.p95Ms.toFixed(6)), minMs: Number(tOnly.minMs.toFixed(6)) },
    tRenderMs,
    formulaSwitchMs,
    setLocaleSamples,
    setLocaleMedianMs,
    allTargetsUpdated,
  },
  strategyComparison: {
    avgBytesPerKey: Object.fromEntries(Object.entries(avgBytes).map(([k, v]) => [k, Number(v.toFixed(2))])),
    comparison34: {
      rows: comparison.rows,
      ranking: comparison.ranking,
      runtime: { loadBytes: comparison.runtime.loadBytes, switchTimeMs: comparison.runtime.switchTimeMs },
      perLocale: {
        loadBytes: comparison.perLocale.loadBytes,
        avgArtifactBytes: comparison.perLocale.avgArtifactBytes,
        totalAllArtifactsBytes: comparison.perLocale.totalAllArtifactsBytes,
        switchTimeMs: comparison.perLocale.switchTimeMs,
        worstLocale: comparison.perLocale.worstLocale,
        artifacts: comparison.perLocale.artifacts,
      },
    },
    comparison120: conclusions.implementationChoice.comparison120Keys,
    artifactLoad,
    pickDefault,
    pickSizeFirst,
    frequency: { high: freqHigh, low: freqLow },
  },
  conclusions,
};

writeFileSync(join(__dirname, 'results.json'), JSON.stringify(results, null, 2) + '\n', 'utf8');
console.log('\n=== 三个结论 ===');
console.log(JSON.stringify(conclusions, null, 2));
console.log('\n已写入 i18n/bench/results.json');

// 硬失败条件：锚点核对与确定性必须成立（计时波动不参与）
if (!conclusions.detection.within20pct) throw new Error('硬编码比例偏离 0.15 超过两成');
if (!conclusions.layout.within20pct) throw new Error('英文膨胀实测偏离 1.30 超过两成');
if (!deterministic) throw new Error('同一文案两次渲染结果不一致');
if (audit.en.adaptiveTruncated !== 0) throw new Error('新布局规则下英文按钮仍有截断');
if (pickDefault.picked !== 'runtime-table') throw new Error('默认预算下应选 runtime-table');
if (pickSizeFirst.picked !== 'per-locale-build') throw new Error('严格体积预算下应选 per-locale-build');
if (freqHigh.strategy !== 'hot' || freqLow.strategy !== 'restart') throw new Error('频率取舍阈值两侧分支不正确');
