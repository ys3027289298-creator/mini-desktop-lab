import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  DAY_MS, CERT_THRESHOLD_DAYS, CERT_LEAD_TIME_DAYS, certThresholdDays,
  evaluateCertValidity, evaluateX509Cert, evaluateCertChain,
  evaluateChainEnvironment, chainRootFingerprint,
} from '../src/cert-policy.mjs';
import { makeCertFixtures } from '../test-helpers/certs.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'src', 'admission-cli.mjs');

test('阈值公式 = 采购 10 + 验证 7 + 改流水线 5 + 缓冲 8 = 30 天', () => {
  assert.equal(certThresholdDays(CERT_LEAD_TIME_DAYS), 30);
  assert.equal(CERT_THRESHOLD_DAYS, 30);
});

test('剩余 60 天放行；29 天中止', () => {
  const now = 0;
  const pass = evaluateCertValidity({ notAfter: now + 60 * DAY_MS, now });
  assert.equal(pass.decision, 'pass');
  assert.equal(pass.reason, 'cert_ok');
  const block = evaluateCertValidity({ notAfter: now + 29 * DAY_MS, now });
  assert.equal(block.decision, 'abort');
  assert.equal(block.reason, 'cert_below_threshold');
});

test('边界：恰好 30 天放行，差 1ms 中止（严格低于阈值）', () => {
  const now = 1_700_000_000_000;
  const exact = evaluateCertValidity({ notAfter: now + 30 * DAY_MS, now });
  assert.equal(exact.decision, 'pass');
  const oneMsLess = evaluateCertValidity({ notAfter: now + 30 * DAY_MS - 1, now });
  assert.equal(oneMsLess.decision, 'abort');
  assert.equal(oneMsLess.reason, 'cert_below_threshold');
});

test('已过期证书报 cert_expired；未生效证书报 cert_not_yet_valid', () => {
  const now = 1_700_000_000_000;
  assert.equal(evaluateCertValidity({ notBefore: now - 10 * DAY_MS, notAfter: now - 1, now }).reason, 'cert_expired');
  const future = evaluateCertValidity({ notBefore: now + DAY_MS, notAfter: now + 100 * DAY_MS, now });
  assert.equal(future.reason, 'cert_not_yet_valid');
  assert.equal(future.decision, 'abort');
});

test('判定纯函数：同输入同 now 两次结果 deepEqual', () => {
  const now = 1_700_000_000_000;
  const a = evaluateCertValidity({ notAfter: now + 20 * DAY_MS, now });
  const b = evaluateCertValidity({ notAfter: now + 20 * DAY_MS, now });
  assert.deepEqual(a, b);
});

test('真实 X.509 leaf：按相对 validTo 注入 now 命中阈值边界', () => {
  const fx = makeCertFixtures();
  const at31 = evaluateX509Cert(fx.leafCert, { now: fx.leafNotAfterMs - 31 * DAY_MS });
  assert.equal(at31.decision, 'pass');
  const at30 = evaluateX509Cert(fx.leafCert, { now: fx.leafNotAfterMs - 30 * DAY_MS });
  assert.equal(at30.decision, 'pass'); // 恰好 30 天
  const at29 = evaluateX509Cert(fx.leafCert, { now: fx.leafNotAfterMs - 29 * DAY_MS });
  assert.equal(at29.decision, 'abort');
  assert.equal(at29.reason, 'cert_below_threshold');
  const expired = evaluateX509Cert(fx.leafCert, { now: fx.leafNotAfterMs + DAY_MS });
  assert.equal(expired.reason, 'cert_expired');
  assert.match(at31.fingerprint256, /^[0-9A-F:]+$/);
});

test('真实三级链（leaf+intermediate+root）在有效期内整链通过且链接闭合', () => {
  const fx = makeCertFixtures();
  const now = fx.leafNotAfterMs - 100 * DAY_MS;
  const chain = evaluateCertChain(fx.chainPems, { now });
  assert.equal(chain.decision, 'pass', JSON.stringify(chain.reasons));
  assert.equal(chain.certCount, 3);
  assert.ok(chain.links.every((l) => l.ok));
  assert.equal(chain.rootFingerprint256, chainRootFingerprint(fx.chainPems));
  assert.equal(chain.rootFingerprint256, fx.rootCert.fingerprint256);
});

test('链中根证书过期则整链中止（fail-closed）', () => {
  const fx = makeCertFixtures();
  // root 有效期 3650 天；把 now 放到 root 到期之后、leaf 到期之前不可能（leaf 1 年 < root 10 年），
  // 所以用 threshold 把 root 判到阈值以下来模拟「链上某证临近到期」。
  const now = Date.parse(fx.rootCert.validTo) - 10 * DAY_MS;
  const chain = evaluateCertChain(fx.chainPems, { now, thresholdDays: 30 });
  assert.equal(chain.decision, 'abort');
  assert.ok(chain.reasons.includes('cert_below_threshold'));
  const rootVerdict = chain.perCert[2];
  assert.equal(rootVerdict.decision, 'abort');
});

test('环境链约束：preprod/prod 必须匹配生产根指纹；自签链在 preprod 被拒', () => {
  const fx = makeCertFixtures();
  const ok = evaluateChainEnvironment({ environment: 'preprod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp });
  assert.equal(ok.decision, 'pass');
  const mismatch = evaluateChainEnvironment({ environment: 'prod', chainRootFp: fx.selfRootFp, productionRootFp: fx.rootFp });
  assert.equal(mismatch.decision, 'abort');
  assert.equal(mismatch.reason, 'chain_root_mismatch');
  const tagged = evaluateChainEnvironment({ environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp, testOnly: true });
  assert.equal(tagged.reason, 'test_cert_in_release_channel');
  const dev = evaluateChainEnvironment({ environment: 'dev', chainRootFp: fx.selfRootFp });
  assert.equal(dev.decision, 'pass');
  assert.equal(dev.allowedSelfSigned, true);
});

test('准入 CLI：固定 now 下通过退出码 0 且输出 admit', () => {
  const fx = makeCertFixtures();
  const now = fx.leafNotAfterMs - 60 * DAY_MS;
  const r = spawnSync(process.execPath, [CLI, '--chain', fx.path('leaf.pem'), '--now', String(now)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'admit');
  assert.equal(out.checks.cert.decision, 'pass');
});

test('准入 CLI：证书过期退出码 2 且结论 abort（流水线据此中止）', () => {
  const fx = makeCertFixtures();
  const now = fx.leafNotAfterMs + 5 * DAY_MS;
  const r = spawnSync(process.execPath, [CLI, '--cert', fx.path('leaf.pem'), '--now', String(now)], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'abort');
  assert.ok(out.reasons.includes('cert_expired'));
});

test('准入 CLI：参数缺失退出码 1', () => {
  const r = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(r.status, 1);
});

test('准入 CLI：同一证书同一固定 now 跑两次输出结论完全一致', () => {
  const fx = makeCertFixtures();
  const now = fx.leafNotAfterMs - 15 * DAY_MS; // 低于 30 阈值 → abort
  const run = () => spawnSync(process.execPath, [CLI, '--chain', fx.path('chain.pem') || fx.path('leaf.pem'), '--now', String(now)], { encoding: 'utf8' });
  fx.writeFile('chain.pem', fx.chainPemBundle);
  const a = run();
  const b = run();
  assert.equal(a.status, 2);
  assert.equal(a.stdout, b.stdout);
  assert.equal(JSON.parse(a.stdout).decision, 'abort');
});
