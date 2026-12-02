// 两种 i18n 落地实现的量化对照：
//   A runtime-table 运行时查表：一个产物里带全部语言词典 + 查表/插值运行时；
//                               切语言 = 进程内通知重渲染，切换快；首包/首载体积大。
//   B per-locale-build 构建期独立产物：每种语言构建一个只含该语言文案的产物；
//                               单语产物体积小；切语言要重新加载产物（reload + 重新初始化）。
// 两个指标各算一次：switchTimeMs（切换耗时）与 loadBytes（本次切换/首载要加载的体积），
// 然后归一化加权排序；也可以用硬性预算做约束选型。

import { switchCost } from './store.mjs';

// 依据各语言「每条消息平均 UTF-8 字节」推算词典体积
export function dictionaryBytes({ keys, avgBytesPerKeyByLocale }) {
  return Object.fromEntries(
    Object.entries(avgBytesPerKeyByLocale).map(([locale, avg]) => [locale, Math.round(keys * avg)]),
  );
}

export function compareImplementations({
  locales,
  keys,
  avgBytesPerKeyByLocale,
  runtimeBytes = 3500,        // A：查表+占位插值运行时
  compiledRuntimeBytes = 900, // B：构建期内联后只留很小的渲染函数表
  reloadOverheadMs = 200,     // B：webview/页面重新加载+初始化的固定开销（模型假设，bench 实测解析部分）
  parseMsPerByte = 0.00002,   // B：产物读取+JSON 解析/求值的单位成本
  refs = 240,
  perRenderMs = 0.0005,
}) {
  const dict = dictionaryBytes({ keys, avgBytesPerKeyByLocale });
  const dictTotal = Object.values(dict).reduce((a, b) => a + b, 0);
  const renderMs = switchCost({ refs, perRenderMs }); // T_switch = N_refs * t_render

  // A：全语言单包，切换不加载新资源
  const runtime = {
    id: 'runtime-table',
    label: 'A 运行时查表（全语言单包）',
    mechanism: 'locale 状态变更 → 订阅绑定同步重取文案',
    reloads: false,
    loadBytes: runtimeBytes + dictTotal,
    dictionaryBytes: dict,
    switchTimeMs: renderMs,
    components: { renderMs },
  };

  // B：每种语言一个独立产物；切换 = 重新加载该语言产物
  const artifacts = Object.fromEntries(
    locales.map((locale) => {
      const artifactBytes = compiledRuntimeBytes + (dict[locale] ?? 0);
      const loadParseMs = artifactBytes * parseMsPerByte;
      return [locale, {
        locale,
        artifactBytes,
        switchTimeMs: reloadOverheadMs + loadParseMs + renderMs,
        components: { reloadOverheadMs, loadParseMs, renderMs },
      }];
    }),
  );
  const artifactSizes = Object.values(artifacts).map((a) => a.artifactBytes);
  const switchTimes = Object.values(artifacts).map((a) => a.switchTimeMs);
  const perLocale = {
    id: 'per-locale-build',
    label: 'B 构建期每语言独立产物',
    mechanism: '构建期按语言裁剪打包；切换语言 → 加载并重新初始化该语言产物',
    reloads: true,
    artifacts,
    // 每次切换/首载只需要当前语言产物：用最大（最坏）语言做代表指标
    loadBytes: Math.max(...artifactSizes),
    avgArtifactBytes: Math.round(artifactSizes.reduce((a, b) => a + b, 0) / artifactSizes.length),
    totalAllArtifactsBytes: artifactSizes.reduce((a, b) => a + b, 0),
    switchTimeMs: Math.max(...switchTimes),
    worstLocale: locales[switchTimes.findIndex((t) => t === Math.max(...switchTimes))],
  };

  const rows = [
    { id: runtime.id, label: runtime.label, switchTimeMs: runtime.switchTimeMs, loadBytes: runtime.loadBytes },
    { id: perLocale.id, label: perLocale.label, switchTimeMs: perLocale.switchTimeMs, loadBytes: perLocale.loadBytes },
  ];
  const ranking = rankStrategies(rows);
  return {
    scale: { locales: locales.length, keys },
    runtime,
    perLocale,
    rows,
    ranking,
    picked: ranking[0].id,
  };
}

// 归一化加权排序：两项都是越小越好；默认切换耗时权重更高（任务场景里「切了没反应」是主故障）
export function rankStrategies(rows, { weights = { time: 0.6, size: 0.4 } } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('rankStrategies: rows 不能为空');
  const tMax = Math.max(...rows.map((r) => r.switchTimeMs));
  const bMax = Math.max(...rows.map((r) => r.loadBytes));
  if (tMax <= 0 || bMax <= 0) throw new Error('rankStrategies: 指标须为正数');
  return rows
    .map((r) => ({
      id: r.id,
      switchTimeMs: r.switchTimeMs,
      loadBytes: r.loadBytes,
      timeNorm: r.switchTimeMs / tMax,
      sizeNorm: r.loadBytes / bMax,
      score: weights.time * (r.switchTimeMs / tMax) + weights.size * (r.loadBytes / bMax),
    }))
    .sort((a, b) => a.score - b.score);
}

// 预算约束选型：切换耗时与体积都要落在预算内；都不满足时退回加权排序第一名
export function pickImplementation(comparisonOrRows, { maxSwitchMs = 100, maxLoadBytes = 512 * 1024, weights } = {}) {
  const rows = Array.isArray(comparisonOrRows) ? comparisonOrRows : comparisonOrRows.rows;
  const feasible = rows.filter((r) => r.switchTimeMs <= maxSwitchMs && r.loadBytes <= maxLoadBytes);
  const pool = feasible.length > 0 ? feasible : rows;
  const ranking = rankStrategies(pool, weights ? { weights } : {});
  const winner = ranking[0];
  return {
    picked: winner.id,
    feasible: feasible.map((r) => r.id),
    budgets: { maxSwitchMs, maxLoadBytes },
    ranking,
    reason: feasible.length === 0
      ? '没有方案同时满足两项预算，按加权得分取最优'
      : `满足切换 ≤${maxSwitchMs}ms 且加载体积 ≤${maxLoadBytes}B 的方案中得分最低`,
  };
}
