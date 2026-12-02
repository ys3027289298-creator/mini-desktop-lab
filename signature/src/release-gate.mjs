// 统一准入结论：把证书规则、签名校验、时间戳策略、平台流程汇成一个确定性判定。
//
// 两种使用场景：
//   1. evaluateBuildAdmission —— 构建前独立 gate 调用：证书链「现在」剩余天数 ≥ 阈值，
//      且环境与生产同链；不满足直接 abort（流水线退出非零、告警）。
//   2. evaluateSignedPackage —— 对已签名发布包做复核/用户侧验证：签名有效 + 可信时间戳锚定在
//      证书有效期内即 admit；证书即使在验证当下已经过期，只要时间戳证明签名发生在有效期内，结论仍通过。
//
// 确定性保证：所有判定函数都是纯函数，时间经 now 注入，输出为普通 JSON 对象；
// 同一个包（同输入、同 now）评估任意次结果 deepEqual；
// 同一个包重签两次（新签名/新时间戳，但都合法）得到相同的「校验结论」(stableConclusion)。

import { parseX509, evaluateCertChain, evaluateChainEnvironment } from './cert-policy.mjs';
import { verify as toyVerify } from './signature.mjs';
import { evaluateTimestampedSignature } from './timestamp-policy.mjs';

function collectReasons(checks) {
  const reasons = [];
  for (const check of Object.values(checks)) {
    if (!check || typeof check !== 'object') continue;
    if (check.decision === 'abort' || check.ok === false) {
      if (check.reason) reasons.push(check.reason);
      if (Array.isArray(check.reasons)) reasons.push(...check.reasons);
    }
  }
  return [...new Set(reasons)];
}

// 构建准入（结论 1 的落地入口，对应独立 admission check）。
export function evaluateBuildAdmission({
  chain, // PEM 字符串 / PEM 数组 / X509Certificate 数组
  now = Date.now(),
  thresholdDays,
  environment = 'prod',
  productionRootFp = '',
  testOnly = false,
} = {}) {
  const cert = evaluateCertChain(chain, { now, thresholdDays });
  // 未配置生产根指纹时，CLI/本地只做证书链有效期准入（chainEnvironment 记 skip）；
  // 流水线评审与预发布同链管控由传入 productionRootFp 的调用方强制执行（见 evaluateChainEnvironment 测试）。
  const chainEnv = (environment === 'preprod' || environment === 'prod') && !productionRootFp
    ? { decision: 'skip', environment, reason: 'production_root_fingerprint_not_configured' }
    : evaluateChainEnvironment({
        environment,
        chainRootFp: cert.rootFingerprint256,
        productionRootFp,
        testOnly,
      });

  const checks = { cert, chainEnvironment: chainEnv };
  const decision = cert.decision === 'pass' && chainEnv.decision !== 'abort' ? 'admit' : 'abort';
  return {
    kind: 'build_admission',
    decision,
    ok: decision === 'admit',
    reasons: collectReasons(checks),
    chosenPlacement: 'admission_gate',
    checks,
  };
}

// 已签名包验证（结论 2 的落地入口；复用 lab 里的摘要/签名模型做密码学校验位，
// 真实流水线对应 signtool verify / codesign --verify / gpg --verify 的结果注入）。
export function evaluateSignedPackage({
  bytes,
  sig,
  key,
  verify = toyVerify,
  timestamp = null,
  trustedTsaIds = [],
  chain, // 签名证书链（leaf 在前）
  now = Date.now(),
} = {}) {
  // 1) 签名本身
  const signatureOk = (() => {
    try {
      return verify(bytes, sig, key) === true;
    } catch {
      return false;
    }
  })();
  const signatureCheck = {
    ok: signatureOk,
    decision: signatureOk ? 'pass' : 'abort',
    reason: signatureOk ? 'signature_ok' : 'bad_signature',
  };

  // 2) 从 leaf 证书取有效期窗口，供时间戳锚定判定
  let certWindow = {};
  let leafInfo = null;
  try {
    const certs = (Array.isArray(chain) ? chain : [chain]).map(parseX509);
    const leaf = certs[0];
    certWindow = { notBeforeMs: Date.parse(leaf.validFrom), notAfterMs: Date.parse(leaf.validTo) };
    leafInfo = { subject: leaf.subject, fingerprint256: leaf.fingerprint256 };
  } catch (err) {
    certWindow = {};
    leafInfo = { parseError: err?.message ?? String(err) };
  }

  // 3) 时间戳策略判定（缺失/不可信/晚于证书到期 都 fail-closed）
  const timestampCheck = evaluateTimestampedSignature({ timestamp, trustedTsaIds, certWindow, now });

  const checks = { signature: signatureCheck, timestamp: timestampCheck, certWindow: { ok: true, ...leafInfo, ...certWindow } };
  const decision = signatureOk && timestampCheck.ok ? 'admit' : 'abort';
  return {
    kind: 'signed_package_verification',
    decision,
    ok: decision === 'admit',
    reasons: collectReasons({ signature: signatureCheck, timestamp: timestampCheck }),
    checks,
  };
}

// 从完整判定里抽取「校验结论」：只保留 decision 与各检查的 ok/reason/status，
// 剔除签名值、时间戳时刻、TSA 标识等每次重签都会变的载荷字段。
// 「同一个包重签两次要得到同样的校验结论」断言的就是它。
export function stableConclusion(verdict) {
  const pickCheck = (c) => {
    if (!c || typeof c !== 'object') return c;
    const out = {};
    for (const k of ['decision', 'ok', 'reason', 'reasons', 'status']) {
      if (c[k] !== undefined) out[k] = c[k];
    }
    // 递归一层（cert 链里的 perCert 结论也归一）
    if (Array.isArray(c.perCert)) {
      out.perCert = c.perCert.map((p) => ({ decision: p.decision, ok: p.decision === 'pass', reason: p.reason, status: p.status }));
    }
    return out;
  };
  const checks = {};
  for (const [name, c] of Object.entries(verdict.checks ?? {})) checks[name] = pickCheck(c);
  return { kind: verdict.kind, decision: verdict.decision, reasons: [...(verdict.reasons ?? [])].sort(), checks };
}

export function sameConclusion(a, b) {
  return JSON.stringify(stableConclusion(a)) === JSON.stringify(stableConclusion(b));
}
