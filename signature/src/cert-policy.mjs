// 结论 1（证书校验规则）：
// 构建前校验签名证书剩余有效期；剩余天数低于换证书流程所需提前量（默认 30 天）一律中止构建。
//
// 阈值不是拍脑袋的安全系数，而是「从发现问题到换上新证书」的流程耗时：
//   thresholdDays = 采购天数 + 验证天数 + 改流水线天数 + 缓冲
// 默认拆解 10 + 7 + 5 + 8 = 30 天（与题目给出的结论一致；各段可按团队实际覆盖）。
//
// 本模块只做纯判定：时间一律由参数注入（now 为毫秒时间戳），
// 同一输入（含同一 now）永远得到同一结论 —— 这是「同一个包重签两次结论一致」的第一层保证。

import { X509Certificate } from 'node:crypto';

export const DAY_MS = 24 * 60 * 60 * 1000;

// 换证书流程的四段耗时（天）。
export const CERT_LEAD_TIME_DAYS = Object.freeze({
  procurement: 10, // 采购：CA 选型、审批、下单、签发
  verification: 7, // 验证：新链在 Windows/macOS 实机安装、签名与 SmartScreen/公证兼容性验证
  pipelineChange: 5, // 改流水线：HSM/密钥接入、CI 变量、签名脚本切换、回滚预案
  buffer: 8, // 缓冲：节假日、CA 排队、验证返工
});

export function certThresholdDays(parts = CERT_LEAD_TIME_DAYS) {
  return parts.procurement + parts.verification + parts.pipelineChange + parts.buffer;
}

// 题目结论：30 天。
export const CERT_THRESHOLD_DAYS = certThresholdDays();

export const CERT_REASON = Object.freeze({
  ok: 'cert_ok',
  notYetValid: 'cert_not_yet_valid',
  expired: 'cert_expired',
  belowThreshold: 'cert_below_threshold',
  parseError: 'cert_parse_error',
});

// 把 Date / 毫秒数 / ISO 字符串 / X509Certificate 的 validTo 统一成毫秒时间戳。
export function toEpochMs(value) {
  if (value == null) return Number.NaN;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') return Date.parse(value);
  if (typeof value?.validTo === 'string') return Date.parse(value.validTo);
  return Number.NaN;
}

// 单张证书的有效期判定。
// 边界口径：remainingDays < thresholdDays 即中止（「低于阈值」）；恰好等于阈值放行，
// 因为阈值本身已含缓冲，剩 30 天正好覆盖整条换证流程。
export function evaluateCertValidity({
  notBefore,
  notAfter,
  now = Date.now(),
  thresholdDays = CERT_THRESHOLD_DAYS,
  subject = '',
  issuer = '',
} = {}) {
  const nowMs = toEpochMs(now);
  const nbMs = toEpochMs(notBefore);
  const naMs = toEpochMs(notAfter);
  if (!Number.isFinite(nowMs) || !Number.isFinite(naMs)) {
    return {
      decision: 'abort',
      status: 'unparsable',
      reason: CERT_REASON.parseError,
      subject, issuer,
      now: new Date(nowMs).toISOString(),
      notAfter: Number.isFinite(naMs) ? new Date(naMs).toISOString() : null,
      remainingMs: null,
      remainingDays: null,
      remainingWholeDays: null,
      thresholdDays,
    };
  }

  const remainingMs = naMs - nowMs;
  const remainingDays = remainingMs / DAY_MS;
  const base = {
    subject, issuer,
    now: new Date(nowMs).toISOString(),
    notBefore: Number.isFinite(nbMs) ? new Date(nbMs).toISOString() : null,
    notAfter: new Date(naMs).toISOString(),
    remainingMs,
    remainingDays,
    remainingWholeDays: Math.floor(remainingDays),
    thresholdDays,
  };

  if (Number.isFinite(nbMs) && nowMs < nbMs) {
    return { ...base, decision: 'abort', status: 'not_yet_valid', reason: CERT_REASON.notYetValid };
  }
  if (remainingMs <= 0) {
    return { ...base, decision: 'abort', status: 'expired', reason: CERT_REASON.expired };
  }
  if (remainingDays < thresholdDays) {
    return { ...base, decision: 'abort', status: 'expiring_soon', reason: CERT_REASON.belowThreshold };
  }
  return { ...base, decision: 'pass', status: 'valid', reason: CERT_REASON.ok };
}

// 解析 PEM/DER 证书（Node 内置 X509Certificate，无外部依赖）。
export function parseX509(input) {
  if (input instanceof X509Certificate) return input;
  return new X509Certificate(input);
}

// 对真实 X.509 证书做规则判定。
export function evaluateX509Cert(certInput, { now = Date.now(), thresholdDays = CERT_THRESHOLD_DAYS } = {}) {
  const cert = parseX509(certInput);
  const verdict = evaluateCertValidity({
    notBefore: cert.validFrom,
    notAfter: cert.validTo,
    now,
    thresholdDays,
    subject: cert.subject,
    issuer: cert.issuer,
  });
  return {
    ...verdict,
    fingerprint256: cert.fingerprint256,
    serialNumber: cert.serialNumber,
    isCa: cert.ca,
  };
}

// 证书链身份：直接采用 Node X509 的 fingerprint256（根 DER 的 SHA-256，冒号分隔大写），
// 作为「同一套证书链」的稳定指纹。预发布与生产必须是同一个根指纹 —— 自签测试链不可能相等。
export function chainRootFingerprint(chainCerts) {
  const certs = (Array.isArray(chainCerts) ? chainCerts : [chainCerts]).map(parseX509);
  const root = certs.find((c) => c.subject === c.issuer) ?? certs[certs.length - 1];
  return root.fingerprint256;
}

// 校验整条链：每张证书都要在有效期内（构建时点），且签发关系闭合。
// 返回逐证结论与整条链的汇总结论；任一证中止则整链中止（fail-closed）。
export function evaluateCertChain(chainPemsOrCerts, { now = Date.now(), thresholdDays = CERT_THRESHOLD_DAYS } = {}) {
  const certs = (Array.isArray(chainPemsOrCerts) ? chainPemsOrCerts : [chainPemsOrCerts]).map(parseX509);
  const perCert = certs.map((cert) => {
    const v = evaluateX509Cert(cert, { now, thresholdDays });
    return v;
  });

  // 签发关系：相邻证书用 X509Certificate.checkIssued 验证；
  // 该 API 在个别 Node 版本对顺序敏感，失败时退化为 subject/issuer 名称比对。
  const links = [];
  let linkOk = true;
  for (let i = 0; i < certs.length - 1; i++) {
    const leaf = certs[i];
    const issuer = certs[i + 1];
    let issued = false;
    try {
      issued = typeof leaf.checkIssued === 'function' ? leaf.checkIssued(issuer) : false;
    } catch {
      issued = false;
    }
    const nameMatch = leaf.issuer === issuer.subject;
    const ok = issued || nameMatch;
    links.push({ leafSubject: leaf.subject, issuerSubject: issuer.subject, checkIssued: issued, nameMatch, ok });
    if (!ok) linkOk = false;
  }

  const rootFp = chainRootFingerprint(certs);
  const aborted = perCert.filter((v) => v.decision === 'abort');
  const decision = aborted.length > 0 || !linkOk ? 'abort' : 'pass';
  const reasons = [
    ...new Set(aborted.map((v) => v.reason)),
    ...(linkOk ? [] : ['chain_link_broken']),
  ];

  return {
    decision,
    ok: decision === 'pass',
    reason: reasons[0] ?? CERT_REASON.ok,
    reasons,
    rootFingerprint256: rootFp,
    certCount: certs.length,
    perCert,
    links,
    now: new Date(toEpochMs(now)).toISOString(),
    thresholdDays,
  };
}

// 环境-证书链约束（题目反例的直接落地）：
// dev/本机测试允许自签链（但产物必须打 testOnly，且不得进发布通道）；
// preprod 与 prod 必须使用与生产完全相同的证书链根指纹。
export function evaluateChainEnvironment({
  environment, // 'dev' | 'preprod' | 'prod'
  chainRootFp,
  productionRootFp,
  testOnly = false,
} = {}) {
  const env = String(environment || 'dev').toLowerCase();
  if (env === 'dev') {
    // 开发环境用自签链可以，但测试产物永远不能流入发布。
    return {
      decision: 'pass',
      environment: env,
      allowedSelfSigned: true,
      testOnlyRequired: true,
      reason: testOnly ? 'dev_test_chain_tagged' : 'dev_chain_requires_test_only_tag',
      testOnly,
    };
  }
  if (env !== 'preprod' && env !== 'prod') {
    return { decision: 'abort', environment: env, reason: 'unknown_environment' };
  }
  if (testOnly) {
    return { decision: 'abort', environment: env, reason: 'test_cert_in_release_channel', testOnly: true };
  }
  if (!productionRootFp) {
    return { decision: 'abort', environment: env, reason: 'production_root_fingerprint_not_configured' };
  }
  if (chainRootFp !== productionRootFp) {
    return {
      decision: 'abort',
      environment: env,
      reason: 'chain_root_mismatch',
      chainRootFp,
      productionRootFp,
    };
  }
  return { decision: 'pass', environment: env, reason: 'production_chain_match', chainRootFp };
}
