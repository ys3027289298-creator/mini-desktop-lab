import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign } from '../src/signature.mjs';
import {
  evaluateBuildAdmission, evaluateSignedPackage, stableConclusion, sameConclusion,
} from '../src/release-gate.mjs';
import { DAY_MS } from '../src/cert-policy.mjs';
import { makeCertFixtures } from '../test-helpers/certs.mjs';

const FIXED_NOW = Date.parse('2026-12-03T12:00:00Z');

function signedPackage({ bytes = 'release-pkg.bin', key = 'prod-signing-key', tsIssuedAt, tsa = 'digicert', now, chain } = {}) {
  const fx = makeCertFixtures();
  const sig = sign(bytes, key);
  const issuedAt = tsIssuedAt ?? fx.leafNotAfterMs - 100 * DAY_MS;
  return {
    bytes, sig, key,
    timestamp: { token: Buffer.from([0x30, 1, 2]), tsa, issuedAt },
    trustedTsaIds: ['digicert', 'sectigo', 'globalsign'],
    chain: chain ?? fx.chainPems,
    // 验证时刻取签名时刻之后 1 分钟（默认场景证书仍在有效期内）
    now: now ?? issuedAt + 60_000,
  };
}

test('构建准入：生产链 + 证书剩余充足 → admit；结论含独立 gate 选型', () => {
  const fx = makeCertFixtures();
  const now = fx.leafNotAfterMs - 200 * DAY_MS;
  const v = evaluateBuildAdmission({
    chain: fx.chainPems, now, environment: 'prod', productionRootFp: fx.rootFp,
  });
  assert.equal(v.decision, 'admit');
  assert.equal(v.chosenPlacement, 'admission_gate');
  assert.deepEqual(v.reasons, []);
});

test('构建准入：剩余 20 天低于 30 阈值 → abort 且原因可定位', () => {
  const fx = makeCertFixtures();
  const v = evaluateBuildAdmission({
    chain: fx.chainPems, now: fx.leafNotAfterMs - 20 * DAY_MS,
    environment: 'prod', productionRootFp: fx.rootFp,
  });
  assert.equal(v.decision, 'abort');
  assert.ok(v.reasons.includes('cert_below_threshold'));
});

test('构建准入：预发布用自签链（与生产不同根）→ abort', () => {
  const fx = makeCertFixtures();
  const v = evaluateBuildAdmission({
    chain: fx.selfChainPems, now: FIXED_NOW,
    environment: 'preprod', productionRootFp: fx.rootFp,
  });
  assert.equal(v.decision, 'abort');
  assert.ok(v.reasons.includes('chain_root_mismatch'));
});

test('已签名包：签名 + 时间戳锚定在证书窗口内 → admit', () => {
  const v = evaluateSignedPackage(signedPackage());
  assert.equal(v.decision, 'admit', JSON.stringify(v.reasons));
});

test('已签名包：缺时间戳 → abort（不允许跳过时间戳）', () => {
  const p = signedPackage();
  const v = evaluateSignedPackage({ ...p, timestamp: null });
  assert.equal(v.decision, 'abort');
  assert.ok(v.reasons.includes('missing_timestamp'));
});

test('已签名包：签名被篡改 → bad_signature 先于一切', () => {
  const p = signedPackage();
  const v = evaluateSignedPackage({ ...p, bytes: 'tampered' });
  assert.equal(v.decision, 'abort');
  assert.ok(v.reasons.includes('bad_signature'));
});

test('已签名包：验证当下证书已过期，但时间戳签在有效期内 → 仍 admit（时间戳保护已发布包）', () => {
  const fx = makeCertFixtures();
  // 签名时刻锚在 leaf 到期前 10 天；验证时刻放到 leaf 到期后 200 天。
  const p = signedPackage({ tsIssuedAt: fx.leafNotAfterMs - 10 * DAY_MS });
  const v = evaluateSignedPackage({ ...p, now: fx.leafNotAfterMs + 200 * DAY_MS });
  assert.equal(v.decision, 'admit', JSON.stringify(v.reasons));
  assert.equal(v.checks.timestamp.anchoredWithinCertWindow, true);
});

test('已签名包：时间戳晚于证书到期 → abort', () => {
  const fx = makeCertFixtures();
  const p = signedPackage({ tsIssuedAt: fx.leafNotAfterMs + 5 * DAY_MS });
  const v = evaluateSignedPackage({ ...p, now: fx.leafNotAfterMs + 6 * DAY_MS });
  assert.equal(v.decision, 'abort');
  assert.ok(v.reasons.includes('timestamp_after_cert_expiry'));
});

test('【确定性】同一个包评估任意两次，完整结论 deepEqual', () => {
  const p = signedPackage();
  const a = evaluateSignedPackage(p);
  const b = evaluateSignedPackage({ ...p });
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('【重签两次】同一个包重签两次（不同时间戳/TSA 载荷）→ 校验结论完全一致', () => {
  const fx = makeCertFixtures();
  // 验证时刻取两次签名时刻之后（第二次锚在到期前 40 天），且证书仍有效
  const verifyNow = fx.leafNotAfterMs - 30 * DAY_MS;
  const base = { bytes: 'same-package-bytes', key: 'prod-key', chain: fx.chainPems, now: verifyNow };
  // 第一次重签：digicert 时间戳，锚在到期前 100 天
  const sign1 = {
    ...base,
    sig: sign(base.bytes, base.key),
    timestamp: { token: Buffer.from([1]), tsa: 'digicert', issuedAt: fx.leafNotAfterMs - 100 * DAY_MS },
    trustedTsaIds: ['digicert', 'sectigo', 'globalsign'],
  };
  // 第二次重签：sectigo 时间戳，时刻不同（到期前 40 天，仍在窗口内），token 不同
  const sign2 = {
    ...base,
    sig: sign(base.bytes, base.key), // 同一密钥同一内容 → 签名值相同；真实场景签名也可能含随机填充，但策略结论不依赖载荷
    timestamp: { token: Buffer.from([9, 9, 9]), tsa: 'sectigo', issuedAt: fx.leafNotAfterMs - 40 * DAY_MS },
    trustedTsaIds: ['digicert', 'sectigo', 'globalsign'],
  };
  const v1 = evaluateSignedPackage(sign1);
  const v2 = evaluateSignedPackage(sign2);
  assert.equal(v1.decision, 'admit');
  assert.equal(v2.decision, 'admit');
  assert.ok(sameConclusion(v1, v2));
  assert.deepEqual(stableConclusion(v1), stableConclusion(v2));
});

test('【重签两次-反例对照】两次重签中一次时间戳缺失 → 结论不同且那次 abort', () => {
  const fx = makeCertFixtures();
  const verifyNow = fx.leafNotAfterMs - 49 * DAY_MS;
  const good = evaluateSignedPackage({
    bytes: 'pkg', key: 'k', sig: sign('pkg', 'k'), chain: fx.chainPems, now: verifyNow,
    timestamp: { token: Buffer.from([1]), tsa: 'digicert', issuedAt: fx.leafNotAfterMs - 50 * DAY_MS },
    trustedTsaIds: ['digicert'],
  });
  const bad = evaluateSignedPackage({
    bytes: 'pkg', key: 'k', sig: sign('pkg', 'k'), chain: fx.chainPems, now: verifyNow,
    timestamp: null,
  });
  assert.equal(good.decision, 'admit');
  assert.equal(bad.decision, 'abort');
  assert.notDeepEqual(stableConclusion(good), stableConclusion(bad));
});
