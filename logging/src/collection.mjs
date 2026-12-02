// 两种诊断收集方式的定量对照与选择（题述附加决策）：
//   A. 用户主动导出诊断包（界面「导出诊断包」按钮，本地打包、用户自己经工单/邮件发出）
//   B. 崩溃时自动上传（崩溃处理器触发打包并上传到服务端）
// 两个评价轴：问题定位耗时 TTD（分钟，越小越好）与隐私风险（0..1，越小越好）。
// 结论不是拍的：每个轴都有闭式模型，bench 用固定种子的崩溃队列仿真分布。
//
// 选择规则（与题述取舍一致）：
//   1) 合规闸门先行：自动上传必须存在 explicit-opt-in 同意且链路合规，
//      否则它根本不是可交付选项（隐私风险公式里 consentGap=1 且不可被脱敏抵消）；
//   2) 闸门内按两轴加权效用排序（权重显式、可配；默认等权）；
//   3) 当前产品没有同意流时，唯一合格选项是用户主动导出 → 选 A。
//      若未来上线显式同意 + 合规链路，B 的 TTD 优势会在加权排序中胜出。

import { MiB } from './rotation.mjs';

export const STRATEGY_IDS = ['manualExport', 'autoUpload'];

export const STRATEGY_LABELS = {
  manualExport: '用户主动导出诊断包',
  autoUpload: '崩溃后自动上传',
};

// 问题定位耗时（分钟）：从崩溃发生到支持工程师拿到可诊断包。
// 所有参数都可注入，便于测试与仿真。
export function estimateTimeToLocate(strategy, p = {}) {
  if (strategy === 'manualExport') {
    // 最大变量是用户多久后发现并反馈（仿真里用分布采样，这里给中位数式默认）
    const userAckDelayMin = num(p.userAckDelayMin, 30);
    const exportSeconds = num(p.exportSeconds, 3);          // 一键本地打包
    const ticketQueueMin = num(p.ticketQueueMin, 15);        // 工单流转/附件处理
    const engineerPickupMin = num(p.engineerPickupMin, 10);
    return userAckDelayMin + exportSeconds / 60 + ticketQueueMin + engineerPickupMin;
  }
  if (strategy === 'autoUpload') {
    const captureSeconds = num(p.captureSeconds, 1);          // 崩溃捕获+同步落盘
    const uploadSeconds = num(p.uploadSeconds, 20);          // 典型家宽上传 ~1.5MB 包
    const ingestMinutes = num(p.ingestMinutes, 2);           // 服务端入库/通知
    return captureSeconds / 60 + uploadSeconds / 60 + ingestMinutes;
  }
  throw new Error(`未知收集策略: ${strategy}`);
}

// 隐私风险闭式式：
//   risk = clamp01( wConsent*consentGap
//                 + (wScope*scope + wTransmit*transmit + wRetain*retain) * mitigation )
// consentGap：无有效同意=1，用户当次主动操作=0（该次导出本身就是授权），
//             explicit-opt-in=0。脱敏生效时其余三项乘 0.3 的缓解系数，
//             但同意缺口不被脱敏抵消（合规问题不能靠打码洗白）。
export function privacyRisk(strategy, p = {}) {
  const weights = {
    consent: num(p.wConsent, 0.5),
    scope: num(p.wScope, 0.2),
    transmit: num(p.wTransmit, 0.15),
    retain: num(p.wRetain, 0.15),
  };
  const consent = p.consent ?? (strategy === 'manualExport' ? 'explicit-action' : 'none');
  const consentGap = consent === 'none' ? 1 : 0;
  const packageBytes = num(p.packageBytes, 1.5 * MiB); // essential 档典型体积
  const scope = clamp01(packageBytes / (25 * MiB));     // 相对工单附件上界
  const tls = p.tls !== false;
  const transmit = strategy === 'autoUpload' ? (tls ? 0.1 : 0.6) : 0.2;
  const retentionDays = num(p.retentionDays, 30);
  const retain = clamp01(retentionDays / 90);
  const mitigation = p.redaction === false ? 1 : 0.3; // 统一脱敏的缓解
  const base = weights.scope * scope + weights.transmit * transmit + weights.retain * retain;
  return clamp01(weights.consent * consentGap + base * mitigation);
}

// 单策略两轴指标 + 归一化效用（TTD 以 30 分钟为尺度做 inverse，risk 直接取补）。
export function evaluateStrategy(strategy, { params = {}, ttdScaleMin = 30 } = {}) {
  const ttdMinutes = estimateTimeToLocate(strategy, params);
  const risk = privacyRisk(strategy, params);
  const ttdUtility = 1 / (1 + ttdMinutes / ttdScaleMin);
  const privacyUtility = 1 - risk;
  return { id: strategy, label: STRATEGY_LABELS[strategy], ttdMinutes, privacyRisk: risk, ttdUtility, privacyUtility };
}

// 对照 + 选择。consent: 'none' | 'explicit-opt-in' | 'explicit-action'。
// 默认产品状态是 none（还没有自动上传同意流）。
export function compareCollectionStrategies(options = {}) {
  const {
    consent = 'none',
    ttdWeight = 0.5,
    privacyWeight = 0.5,
    params = {},
    allowAutoWithoutConsent = false,
  } = options;
  if (Math.abs(ttdWeight + privacyWeight - 1) > 1e-9) {
    throw new Error('ttdWeight 与 privacyWeight 之和必须为 1');
  }
  const rows = STRATEGY_IDS.map((id) => {
    const overrides = params[id] ?? {};
    // 顶层 consent 描述的是「自动上传同意流」的产品状态，只决定 autoUpload 的
    // 合规姿态；manualExport 的当次主动操作本身就是授权（privacyRisk 内默认
    // explicit-action），不受该开关影响。共享 params 与 per-strategy 覆盖照旧。
    const strategyParams = id === 'autoUpload'
      ? { ...params, consent, ...overrides }
      : { ...params, ...overrides };
    const r = evaluateStrategy(id, { params: strategyParams });
    return { ...r, score: ttdWeight * r.ttdUtility + privacyWeight * r.privacyUtility };
  });
  const autoEligible = consent === 'explicit-opt-in' || allowAutoWithoutConsent;
  const eligibility = {
    manualExport: true, // 用户主动行为本身构成当次授权，无需前置同意流
    autoUpload: autoEligible,
  };
  const eligibleRows = rows.filter((r) => eligibility[r.id]);
  const ranked = [...eligibleRows].sort((a, b) => b.score - a.score || a.ttdMinutes - b.ttdMinutes);
  const selected = ranked[0]?.id ?? 'manualExport';
  return {
    consent,
    weights: { ttd: ttdWeight, privacy: privacyWeight },
    rows,
    eligibility,
    ranked: ranked.map((r) => r.id),
    selected,
    reason: selectionReason({ selected, consent, rows, autoEligible }),
  };
}

function selectionReason({ selected, consent, rows, autoEligible }) {
  const manual = rows.find((r) => r.id === 'manualExport');
  const auto = rows.find((r) => r.id === 'autoUpload');
  if (selected === 'manualExport' && !autoEligible) {
    return `自动上传缺少 explicit-opt-in 同意（consent=${consent}），合规闸门不通过；`
      + `主动导出 TTD 中位数约 ${manual.ttdMinutes.toFixed(1)} 分钟、隐私风险 ${manual.privacyRisk.toFixed(3)}，`
      + `且不涉及前置隐私同意，是当前唯一可交付选项。自动上传 TTD 约 ${auto.ttdMinutes.toFixed(1)} 分钟但风险 ${auto.privacyRisk.toFixed(3)}。`;
  }
  const winner = rows.find((r) => r.id === selected);
  return `合规闸门通过（consent=${consent}），按两轴加权排序选中 ${winner.label}：`
    + `TTD ${winner.ttdMinutes.toFixed(1)} 分钟，隐私风险 ${winner.privacyRisk.toFixed(3)}。`;
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(x) {
  return Math.max(0, Math.min(1, x));
}

// 确定性伪随机（bench 仿真用；同 seed 同序列，满足重放/复跑一致）。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
