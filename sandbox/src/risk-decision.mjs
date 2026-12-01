// 沙箱路线风险门：「审核流程」还是「fd 原子边界」。
//
// 评审结论把判据写成可复算的式子：
//
//   risk = P(插件审核漏过) × 越权影响(impact)
//   risk > tolerance  → 必须走 fd 方案（最小可信边界 = 路径解析 + 打开 原子操作）
//   risk <= tolerance → 可接受「插件审核 + 流程」路线（加固后的路径检查仍作为纵深防御）
//
// 本模块全部是纯函数：没有随机数、没有时钟、不依赖对象键序/数组顺序的隐式行为。
// 同一套插件清单评任意次、换评审人、打乱键序或插件顺序，结论必须完全一致。

// impact 归一到 [0,1] 时的默认容忍度（期望损失上界）。可由调用方按团队风险偏好覆盖。
export const DEFAULT_TOLERANCE = 0.01;

function asProbability(v, name) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new RangeError(`${name} 必须是 [0,1] 内的数，收到 ${String(v)}`);
  }
  return n;
}

function asNonNegative(v, name) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`${name} 必须是非负有限数，收到 ${String(v)}`);
  }
  return n;
}

// 单个插件/单条路径边界的风险乘积。
export function riskScore({ auditMissProbability, impact } = {}) {
  const p = asProbability(auditMissProbability, 'auditMissProbability');
  const i = asNonNegative(impact, 'impact');
  return p * i;
}

// 路线裁决。严格大于才算「超过容忍度」；恰好相等记 atThreshold，仍走审核路线但留痕。
export function decideRoute(input = {}) {
  const tolerance =
    input.tolerance === undefined ? DEFAULT_TOLERANCE : asNonNegative(input.tolerance, 'tolerance');
  const risk = riskScore(input);
  const exceeds = risk > tolerance;
  return {
    route: exceeds ? 'fd-file-descriptor' : 'audit-process',
    mustUseFd: exceeds,
    risk,
    tolerance,
    exceeds,
    atThreshold: risk === tolerance,
    margin: risk - tolerance,
    rule: 'P(audit_miss) * impact > tolerance => fd',
  };
}

// 布尔便捷判据：乘积超过容忍度即必须上 fd。
export function mustUseFd(input = {}) {
  return decideRoute(input).mustUseFd;
}

// 结构化审核记录 → 漏过概率的确定性估计。
// 固定权重模型：覆盖的控制越多，残余漏过概率越低；全部控制到位仍保留 residualFloor
// 的流程残余（人会疲劳、评审人会轮换）。权重被测试锁定，调整权重必须同时改测试与报告。
export const REVIEW_CONTROL_WEIGHTS = Object.freeze({
  manualCodeReview: 0.3, // 人工逐行审过插件代码
  automatedScan: 0.2, // 静态扫描 / 依赖扫描 / 恶意特征扫描
  manifestLeastPrivilege: 0.15, // 清单能力与根路径最小化
  pathBypassTests: 0.15, // 有软链/大小写/TOCTOU 路径绕过的回归测试
  signedPackage: 0.1, // 包签名与来源校验
  cleanAuditHistory: 0.1, // 历史审核无漏判
});

export function estimateAuditMissProbability(review = {}) {
  const controls = review.controls ?? review;
  const floor = review.residualFloor === undefined ? 0.02 : asProbability(review.residualFloor, 'residualFloor');
  let covered = 0;
  for (const key of Object.keys(REVIEW_CONTROL_WEIGHTS)) {
    if (controls[key]) covered += REVIEW_CONTROL_WEIGHTS[key];
  }
  const uncovered = Math.max(0, 1 - covered);
  return Number(Math.min(1, floor + uncovered * (1 - floor)).toFixed(12));
}

function normalizePlugin(entry, index) {
  if (typeof entry === 'string') entry = { id: entry };
  if (!entry || typeof entry !== 'object') {
    throw new TypeError(`plugins[${index}] 必须是对象或字符串 id`);
  }
  const id = String(entry.id ?? entry.name ?? `plugin-${index}`);
  const auditMissProbability = asProbability(
    entry.auditMissProbability ?? entry.missProbability ?? 0,
    `plugins[${index}](${id}).auditMissProbability`,
  );
  const impact = asNonNegative(entry.impact ?? entry.maxImpact ?? 1, `plugins[${index}](${id}).impact`);
  return {
    id,
    auditMissProbability,
    impact,
    risk: Number((auditMissProbability * impact).toFixed(12)),
    declaredRoots: Array.isArray(entry.declaredRoots) ? [...entry.declaredRoots] : [],
    capabilities: Array.isArray(entry.capabilities) ? [...entry.capabilities] : [],
  };
}

function stableCompareId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// 评估整套插件清单。沙箱边界按「最弱插件」计：整体风险取各插件风险最大值；
// 风险并列时按 id 字典序确定性地选 worst，保证两次评估（含插件顺序打乱）结果一致。
export function evaluateManifest(manifest, options = {}) {
  const tolerance =
    options.tolerance !== undefined
      ? asNonNegative(options.tolerance, 'tolerance')
      : manifest && !Array.isArray(manifest) && manifest.tolerance !== undefined
        ? asNonNegative(manifest.tolerance, 'tolerance')
        : DEFAULT_TOLERANCE;
  const list = Array.isArray(manifest) ? manifest : manifest?.plugins ?? manifest?.entries;
  if (!Array.isArray(list)) {
    throw new TypeError('manifest 必须是插件数组，或 { plugins: [...] }');
  }
  const plugins = list.map(normalizePlugin).sort(stableCompareId);

  let worst = null;
  for (const pl of plugins) {
    if (!worst || pl.risk > worst.risk || (pl.risk === worst.risk && stableCompareId(pl, worst) < 0)) {
      worst = pl;
    }
  }

  const overall = decideRoute({
    auditMissProbability: worst?.auditMissProbability ?? 0,
    impact: worst?.impact ?? 0,
    tolerance,
  });
  const decisions = plugins.map((pl) => ({
    id: pl.id,
    risk: pl.risk,
    ...decideRoute({ auditMissProbability: pl.auditMissProbability, impact: pl.impact, tolerance }),
  }));

  return {
    route: overall.route,
    mustUseFd: overall.mustUseFd,
    rule: overall.rule,
    tolerance,
    risk: worst?.risk ?? 0,
    worstPluginId: worst?.id ?? null,
    plugins,
    decisions,
    // 确定性标记：输出只依赖输入的具名数值字段与 id，不依赖遍历顺序。
    deterministic: true,
  };
}

// 命名别名，便于调用方按评审话术引用。
export const decideSandboxStrategy = decideRoute;
export const assessPluginManifest = evaluateManifest;
