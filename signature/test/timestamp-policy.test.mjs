import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TSA_POLICY, TimestampUnavailableError, backoffDelayMs, worstCaseBudgetMs,
  timestampWithFailover, buildTimestampRequest, evaluateTimestampedSignature,
} from '../src/timestamp-policy.mjs';

const instantSleep = async () => {};

function mockTsa(behavior) {
  // behavior: Map<tsaId, 'ok'|'fail'> 或函数 (endpoint, attempt) => ...
  const calls = [];
  const request = async (endpoint, imprint, opts) => {
    calls.push({ tsa: endpoint.id, imprintLen: imprint.length, timeoutMs: opts.timeoutMs });
    const b = typeof behavior === 'function' ? behavior(endpoint.id, calls.length) : behavior[endpoint.id];
    if (b === 'fail') throw new Error(`TSA ${endpoint.id} 503`);
    return { token: Buffer.from([0x30, 0x0a, 0x02, 0x01, 0x01]), tsa: endpoint.id, issuedAt: 1_700_000_000_000 };
  };
  return { request, calls };
}

test('策略参数：3 端点 × 3 尝试，退避 1s/2s，闭式最坏预算 81s ≤ 外层 120s', () => {
  assert.equal(TSA_POLICY.endpoints.length, 3);
  assert.equal(TSA_POLICY.retriesPerEndpoint + 1, 3);
  assert.equal(backoffDelayMs(0), 1000);
  assert.equal(backoffDelayMs(1), 2000);
  assert.equal(worstCaseBudgetMs(), 81_000);
  assert.ok(worstCaseBudgetMs() <= TSA_POLICY.deadlineMs);
});

test('DER 请求体是合法 SEQUENCE 且确定性（同摘要同字节），含 SHA256 OID', () => {
  const hash = Buffer.alloc(32, 0xAB);
  const a = buildTimestampRequest(hash);
  const b = buildTimestampRequest(hash);
  assert.ok(a.equals(b));
  assert.equal(a[0], 0x30);
  // sha256 OID 内容字节 60 86 48 01 65 03 04 02 01 出现在请求里
  assert.ok(a.includes(Buffer.from([0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01])));
  assert.ok(a.includes(hash));
});

test('主 TSA 前两次失败、第三次成功 → 故障转移成功，记录 2 次失败尝试', async () => {
  let digicertFailsLeft = 2;
  const { request, calls } = mockTsa((tsaId) => {
    if (tsaId === 'digicert' && digicertFailsLeft > 0) {
      digicertFailsLeft -= 1;
      return 'fail';
    }
    return 'ok';
  });
  const res = await timestampWithFailover({ imprint: Buffer.alloc(32, 1), request, sleep: instantSleep, now: () => 1000 });
  assert.equal(res.ok, true);
  assert.equal(res.tsa, 'digicert');
  assert.equal(res.attempts.length, 2); // 前两次失败被记录，第三次成功返回
  assert.equal(calls.length, 3);
});

test('主端点全挂、次端点首发成功 → 用次端点完成', async () => {
  const { request } = mockTsa({ digicert: 'fail', sectigo: 'ok', globalsign: 'ok' });
  const res = await timestampWithFailover({ imprint: '00'.repeat(32), request, sleep: instantSleep });
  assert.equal(res.tsa, 'sectigo');
  assert.equal(res.attempts.length, 3); // digicert 3 次尝试全失败
});

test('所有 TSA 不可用 → 抛 TimestampUnavailableError，9 次尝试，绝不返回无时间戳结果', async () => {
  const { request, calls } = mockTsa({ digicert: 'fail', sectigo: 'fail', globalsign: 'fail' });
  await assert.rejects(
    () => timestampWithFailover({ imprint: 'aa'.repeat(32), request, sleep: instantSleep }),
    (err) => err instanceof TimestampUnavailableError && err.code === 'tsa_unavailable'
  );
  assert.equal(calls.length, 9);
  // 失败关闭不变量：调用方拿不到任何成功结果
  const settled = await Promise.allSettled([
    timestampWithFailover({ imprint: 'aa'.repeat(32), request, sleep: instantSleep }),
  ]);
  assert.equal(settled[0].status, 'rejected');
});

test('外层 deadline 到达 → tsa_deadline 中止', async () => {
  let t = 0;
  const { request } = mockTsa({ digicert: 'fail', sectigo: 'fail', globalsign: 'fail' });
  await assert.rejects(
    () => timestampWithFailover({
      imprint: 'bb'.repeat(32), request,
      sleep: async () => { t += 100_000; }, // 每次退避把时钟推过 deadline
      now: () => t,
      policy: { ...TSA_POLICY, deadlineMs: 120_000, backoffBaseMs: 1000, timeoutMs: 1000, endpoints: TSA_POLICY.endpoints, retriesPerEndpoint: 2 },
    }),
    (err) => err.code === 'tsa_deadline'
  );
});

test('时间戳判定：缺失/无 token → abort（禁止跳过时间戳）', () => {
  const w = { notBeforeMs: 0, notAfterMs: 2_000_000_000_000 };
  assert.equal(evaluateTimestampedSignature({ timestamp: null, certWindow: w }).reason, 'missing_timestamp');
  assert.equal(evaluateTimestampedSignature({ timestamp: { tsa: 'x' }, certWindow: w }).reason, 'timestamp_bad_token');
});

test('时间戳判定：可信 TSA + 时刻落在证书窗口内 → pass；证书日后过期不影响已锚定签名', () => {
  const notAfter = Date.parse('2027-12-03T00:00:00Z');
  const signedAt = Date.parse('2026-12-03T00:00:00Z');
  const v = evaluateTimestampedSignature({
    timestamp: { token: Buffer.from([1]), tsa: 'digicert', issuedAt: signedAt },
    trustedTsaIds: ['digicert', 'sectigo'],
    certWindow: { notBeforeMs: Date.parse('2026-12-03T00:00:00Z'), notAfterMs: notAfter },
    now: Date.parse('2028-06-01T00:00:00Z'), // 验证当下证书早已过期
  });
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.anchoredWithinCertWindow, true);
});

test('时间戳晚于证书到期 → abort（时间戳救不回过期后签名）', () => {
  const notAfter = Date.parse('2026-12-03T00:00:00Z');
  const v = evaluateTimestampedSignature({
    timestamp: { token: Buffer.from([1]), tsa: 'digicert', issuedAt: Date.parse('2027-01-01T00:00:00Z') },
    trustedTsaIds: ['digicert'],
    certWindow: { notBeforeMs: 0, notAfterMs: notAfter },
    now: Date.parse('2027-01-02T00:00:00Z'),
  });
  assert.equal(v.reason, 'timestamp_after_cert_expiry');
});

test('不可信 TSA 与未来时间戳分别被拒', () => {
  const w = { notBeforeMs: 0, notAfterMs: 4_000_000_000_000 };
  assert.equal(
    evaluateTimestampedSignature({ timestamp: { token: Buffer.from([1]), tsa: 'evil-tsa', issuedAt: 1000 }, trustedTsaIds: ['digicert'], certWindow: w }).reason,
    'tsa_not_trusted'
  );
  assert.equal(
    evaluateTimestampedSignature({ timestamp: { token: Buffer.from([1]), tsa: 'digicert', issuedAt: 9_999_999_999_999 }, trustedTsaIds: ['digicert'], certWindow: w, now: () => 1000 }).reason,
    'timestamp_in_future'
  );
});
