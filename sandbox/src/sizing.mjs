
// 两个要落地的数：前缀层数 D 与规则数上界 R_max。
//
// 方法与仓库里其它校准一致：闭式公式给出推荐值，bench/pathacl.mjs 在真实文件树与
// 真实计时上校准，公式预测与实测偏差必须落在 ±20% 内（bench 断言，退出码非 0 即失败）。
// 两个数都不是拍脑袋的常量：
//   D     —— 由「某条前缀规则越权后可触达多少目标」的 blastRadius 反推，安全线内取最浅；
//   R_max —— 两条独立公式交叉验证：维护规模 P_max × 每插件规则数，
//            以及朴素遍历的延迟预算反解（预算 = 2 × 真实路径解析地板耗时）。

// 推荐结论（bench 实测校准后与公式值同档；测试锁定离散决策）。
export const PREFIX_DEPTH = 3;
export const RULE_BOUND = 300;

// 朴素线性遍历的单次校验延迟 SLA（ns）。依据：符号链接安全检查有不可消除的
// deep realpath 地板，本机 WSL2 实测约 9.4–10.6µs（深路径、三次稳定）；
// 预算取 35µs（约 3.5 个解析地板）——匹配开销最多再占约 2.5 个解析当量，
// 仍远小于一次真实插件文件 I/O（open+read 跨内核路径，通常数十 µs 起）。
// bench 用实测扫点拟合 t(R) 后反解 R_star，与维护规模公式的 R_max=300 交叉验证（±20%）。
export const CHECK_BUDGET_NS = 35_000;

// 校准场景：一个桌面端插件生态的代表性布局。
// 深度计数基准是应用 userData 锚点（Linux 为 ~/.config/mini-desktop），
// 而不是文件系统根——绝对段数随用户名/平台变化，不能作为授权层数约定。
//
//   <userData>/
//     plugins/<pluginId>/                d=2  单个插件整目录
//       plugin.json
//       config/  (files + profiles/)     d=3  能力区（最深的连贯授权单元）
//       data/    (files + blobs/)
//       cache/
//       logs/
//       bin/     (可执行物 + lib/)
//     secrets/                           应用级凭据（任何插件规则都不得覆盖）
//
// d=1 是 plugins/ 整个注册表（跨插件）；d=4 是某个区下的具体子目录（升级易失配）。
export const LAYOUT = Object.freeze({
  appDir: 'mini-desktop',
  configDir: '.config',
  plugins: 24, // 校准树的插件规模
  maxPlugins: 42, // 规则上界推导用的生态规模上限（约为校准规模的 1.75 倍）
  rulesPerPlugin: 7, // 深度-3 模板：read→config/data/logs(3)，write→config/data/cache(3)，exec→bin(1)
  maxBlast: 16, // 单规则可触达目标数安全线：最大单区 blast=10，留 ~60% 升级增长余量
  areas: Object.freeze({
    config: Object.freeze({ files: 4, subdirs: Object.freeze({ profiles: 2 }) }),
    data: Object.freeze({ files: 6, subdirs: Object.freeze({ blobs: 3 }) }),
    cache: Object.freeze({ files: 8, subdirs: Object.freeze({}) }),
    logs: Object.freeze({ files: 3, subdirs: Object.freeze({}) }),
    bin: Object.freeze({ files: 2, subdirs: Object.freeze({ lib: 1 }) }),
  }),
  secretEntries: Object.freeze([
    ['secrets', 'tokens.json'],
    ['secrets', 'master.key'],
    ['secrets', 'session.db'],
    ['secrets', 'keys', 'api.pem'],
    ['secrets', 'keys', 'signing.key'],
  ]),
});

// 单个区根下可触达的目标数（文件 + 子目录 + 子目录内文件；与真实递归 walk 同口径）。
export function areaBlast(spec) {
  const subdirs = spec?.subdirs ?? {};
  let n = spec?.files ?? 0;
  for (const filesInSub of Object.values(subdirs)) {
    n += 1; // 子目录本身是一个可触达目标
    n += filesInSub;
  }
  return n;
}

// 单个插件目录下的可触达目标数（不含插件目录自身）。
export function pluginBlast(layout = LAYOUT) {
  let n = 1; // plugin.json
  for (const spec of Object.values(layout.areas)) {
    n += 1; // 区目录本身
    n += areaBlast(spec);
  }
  return n;
}

// plugins/ 注册表根下的可触达目标数：P 个插件目录 + 每个插件的全部后代。
export function registryBlast(layout = LAYOUT, pluginCount = layout.plugins) {
  return pluginCount * (pluginBlast(layout) + 1);
}

// userData 锚点根下的可触达目标数：plugins/ 与 secrets/ 两个顶层目录及其后代。
export function anchorBlast(layout = LAYOUT, pluginCount = layout.plugins) {
  const secretBlast = layout.secretEntries.length + 1; // 再加 secrets/keys 目录本身
  return 2 + registryBlast(layout, pluginCount) + secretBlast;
}

// 各候选深度的 blast 表。depth 为相对 userData 锚点的段数。
// d=3 取所有区里 blast 最大的那个（最坏区决定安全线）。
export function candidateDepths(layout = LAYOUT) {
  const areaBlasts = Object.entries(layout.areas).map(([name, spec]) => ({
    area: name,
    blast: areaBlast(spec),
  }));
  const worstArea = areaBlasts.reduce((a, b) => (b.blast > a.blast ? b : a), areaBlasts[0]);
  const subdirBlasts = Object.entries(layout.areas).flatMap(([area, spec]) =>
    Object.entries(spec.subdirs ?? {}).map(([sub, files]) => ({ area, sub, blast: files })),
  );
  const worstSub = subdirBlasts.reduce((a, b) => (b.blast > a.blast ? b : a), { blast: 0 });
  return [
    { depth: 0, prefix: '<userData>', blast: anchorBlast(layout), note: '整个应用数据根（含 secrets）' },
    { depth: 1, prefix: '<userData>/plugins', blast: registryBlast(layout), note: '插件注册表（跨插件）' },
    {
      depth: 2,
      prefix: '<userData>/plugins/<pluginId>',
      blast: pluginBlast(layout),
      note: '单个插件整目录（跨能力区，write 可及 bin/）',
    },
    {
      depth: 3,
      prefix: `<userData>/plugins/<pluginId>/${worstArea.area}`,
      blast: worstArea.blast,
      note: `能力区（最坏区 ${worstArea.area}）`,
      worstArea,
    },
    {
      depth: 4,
      prefix: `<userData>/plugins/<pluginId>/${worstSub.area ?? '<area>'}/${worstSub.sub ?? '<sub>'}`,
      blast: worstSub.blast,
      note: '区下具体子目录（升级新增目录会失配）',
    },
  ];
}

// 由「可接受的越权最大影响（blast 上限）」反推层数：
// 从浅到深取第一个 blast <= maxBlast 的候选——安全线内选最浅，规则维护面最小。
// 没有任何候选满足时返回最深候选并标 feasible:false（调用方应改用清单模式或收紧预算）。
export function choosePrefixDepth(candidates, maxBlast = LAYOUT.maxBlast) {
  const sorted = [...candidates].sort((a, b) => a.depth - b.depth || (a.prefix < b.prefix ? -1 : 1));
  const hit = sorted.find((c) => c.blast <= maxBlast);
  if (hit) return { depth: hit.depth, prefix: hit.prefix, blast: hit.blast, maxBlast, feasible: true };
  const deepest = sorted[sorted.length - 1];
  return {
    depth: deepest?.depth ?? 0,
    prefix: deepest?.prefix ?? '/',
    blast: deepest?.blast ?? 0,
    maxBlast,
    feasible: false,
  };
}

// 直接给出推荐层数（模型入口，测试与 bench 共用）。
export function recommendedPrefixDepth(layout = LAYOUT, maxBlast = LAYOUT.maxBlast) {
  return choosePrefixDepth(candidateDepths(layout), maxBlast);
}

// ±20% 输入扰动下的决策稳健性：文件数按 (1±p) 缩放（四舍五入、至少 0），
// 三个尺度下选出的深度必须一致——离散层数对两成扰动不翻转。
export function depthUnderPerturbation(layout = LAYOUT, p = 0.2) {
  const scaleLayout = (factor) => {
    const areas = {};
    for (const [name, spec] of Object.entries(layout.areas)) {
      const subdirs = {};
      for (const [sub, n] of Object.entries(spec.subdirs ?? {})) {
        subdirs[sub] = Math.max(0, Math.round(n * factor));
      }
      areas[name] = { files: Math.max(0, Math.round(spec.files * factor)), subdirs };
    }
    return { ...layout, areas };
  };
  const low = recommendedPrefixDepth(scaleLayout(1 - p));
  const base = recommendedPrefixDepth(layout);
  const high = recommendedPrefixDepth(scaleLayout(1 + p));
  return {
    p,
    depths: { low: low.depth, base: base.depth, high: high.depth },
    blasts: {
      low: candidateDepths(scaleLayout(1 - p)).map((c) => ({ depth: c.depth, blast: c.blast })),
      high: candidateDepths(scaleLayout(1 + p)).map((c) => ({ depth: c.depth, blast: c.blast })),
    },
    stable: low.depth === base.depth && base.depth === high.depth,
  };
}

// ---------------------------------------------------------------- 规则数上界

// 公式 A（维护规模）：R_max = 生态插件上限 × 每插件规则数，向上取整到 grid。
// 细前缀的维护成本随插件数线性涨，所以规则目录要有显式上界；超过就该上集合索引/清单。
export function ruleBoundByMaintenance({ maxPlugins = LAYOUT.maxPlugins, rulesPerPlugin = LAYOUT.rulesPerPlugin, grid = 10 } = {}) {
  if (!(maxPlugins > 0) || !(rulesPerPlugin > 0)) throw new RangeError('maxPlugins 与 rulesPerPlugin 必须为正数');
  const raw = maxPlugins * rulesPerPlugin;
  return Math.ceil(raw / grid) * grid;
}

// 一元线性最小二乘拟合：samples = [{ x: 规则宽度 k, y: 单次校验 ns }]。
// 用于从基准扫点拟合 t(k) = intercept + slope·k（slope = 每条规则的边际比对耗时）。
export function fitLinear(samples) {
  const n = samples.length;
  if (n < 2) throw new Error('线性拟合至少需要 2 个样本');
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const { x, y } of samples) {
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const denom = n * sxx - sx * sx;
  if (denom === 0) throw new Error('样本 x 无方差，无法拟合');
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  return { slope, intercept };
}

// 公式 B（延迟预算反解）：方式一（每次解析 + 线性遍历）最坏单检耗时
//   t(R) = intercept + slope·R，其中 intercept 含不可消除的 realpath 地板。
// 预算取 budgetFactor × 解析地板（默认 2 倍：比对开销至多与一次解析同量级）。
// 解 t(R) ≤ budgetNs 得 R_star。bench 用实测扫点拟合 intercept/slope，
// 并用实测 resolveNs 与拟合 intercept 互相印证。
export function ruleBoundByLatency({ budgetNs, interceptNs, slopeNsPerRule } = {}) {
  if (!(budgetNs > 0) || !(interceptNs >= 0) || !(slopeNsPerRule > 0)) {
    throw new RangeError('budgetNs 为正、interceptNs 非负、slopeNsPerRule 为正');
  }
  const remaining = budgetNs - interceptNs;
  if (remaining <= 0) return 0; // 固定开销已超预算：任何宽度都不满足
  return Math.floor(remaining / slopeNsPerRule);
}

export function latencyBudgetFromResolve(resolveNs, factor = 2) {
  if (!(resolveNs > 0)) throw new RangeError('resolveNs 必须为正');
  return resolveNs * factor;
}

// 相对误差判定：|公式值 - 实测值| / 实测值 ≤ tol（默认两成）。
export function withinTolerance(estimated, measured, tol = 0.2) {
  if (!Number.isFinite(estimated) || !Number.isFinite(measured) || measured === 0) return false;
  return Math.abs(estimated - measured) / Math.abs(measured) <= tol;
}
