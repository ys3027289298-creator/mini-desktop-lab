// 结论 2（时间戳策略）：
// 签名必须带「可信时间戳」（RFC 3161 TSA；Windows 用 signtool /tr /td，macOS 用 codesign --timestamp，
// 底层都是同一类 countersignature 时间戳）。时间戳把「签名发生在证书有效期内」固化进签名，
// 证书日后过期，已发布的包仍可验证通过 —— 否则证书一到期，历史发布包全部变成「发布者未知」。
//
// 失败关闭（fail-closed）是硬规则：
//   TSA 偶尔不可用时，允许「重试 + 换 TSA」，但所有 TSA 都失败时必须中止构建并告警，
//   绝不允许「跳过时间戳继续签」—— 没有时间戳的签名在证书到期后就是定时炸弹。
//
// 核心策略参数（闭式预算，bench 用 mock TSA 实测校准，误差 ≤20%）：
//   3 个独立 TSA × 每端 3 次尝试（1 次首发 + 2 次重试）
//   单次请求超时 8s；确定性退避 1s、2s（不用随机抖动，保证同输入同结论）
//   单端最坏 = 3×8s + (1+2)s = 27s；三端最坏预算 = 81s；外层 deadline 120s 兜底。

export const TSA_POLICY = Object.freeze({
  endpoints: Object.freeze([
    { id: 'digicert', url: 'http://timestamp.digicert.com' },
    { id: 'sectigo', url: 'http://timestamp.sectigo.com' },
    { id: 'globalsign', url: 'http://timestamp.globalsign.com' },
  ]),
  timeoutMs: 8_000,
  retriesPerEndpoint: 2, // 额外重试次数 → 每端 attempts = 3
  backoffBaseMs: 1_000, // 第 k 次失败后等待 base * 2^k：1s, 2s
  deadlineMs: 120_000, // 整个时间戳阶段的外层上限
  // 校验时间戳时允许的未来时钟偏差（TSA 与构建机时钟不同步），超过判 future。
  maxFutureSkewMs: 5 * 60_000,
});

export class TimestampUnavailableError extends Error {
  constructor(message, { attempts = [], code = 'tsa_unavailable' } = {}) {
    super(message);
    this.name = 'TimestampUnavailableError';
    this.code = code; // tsa_unavailable | tsa_deadline
    this.attempts = attempts;
  }
}

export function attemptCount(policy = TSA_POLICY) {
  return policy.retriesPerEndpoint + 1;
}

// 第 k 次失败后的退避时长（k 从 0 开始）：base, 2*base, 4*base ...
export function backoffDelayMs(k, policy = TSA_POLICY) {
  return policy.backoffBaseMs * 2 ** k;
}

// 闭式最坏情况预算：所有端点、所有尝试都吃满超时，且退避全部发生。
export function worstCaseBudgetMs(policy = TSA_POLICY) {
  const attempts = attemptCount(policy);
  const perEndpoint = attempts * policy.timeoutMs
    + Array.from({ length: policy.retriesPerEndpoint }, (_, k) => backoffDelayMs(k, policy)).reduce((a, b) => a + b, 0);
  return policy.endpoints.length * perEndpoint;
}

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 故障转移取时间戳。
// request(endpoint, imprint, { timeoutMs }) -> { token, issuedAt?, tsa? } 或抛错。
// 依赖全部可注入（sleep / now / request），测试与 bench 用内存 mock，生产用 rfc3161Request。
export async function timestampWithFailover({
  imprint,
  policy = TSA_POLICY,
  request,
  sleep = realSleep,
  now = () => Date.now(),
  signal,
} = {}) {
  if (typeof request !== 'function') throw new Error('timestampWithFailover 需要注入 request 实现');
  const started = now();
  const attempts = [];
  const deadlineAt = started + policy.deadlineMs;

  const expired = () => now() >= deadlineAt;
  const aborted = () => signal?.aborted === true;

  for (const endpoint of policy.endpoints) {
    for (let attempt = 0; attempt < attemptCount(policy); attempt++) {
      if (aborted()) {
        throw new TimestampUnavailableError('时间戳阶段被中止', { attempts, code: 'tsa_aborted' });
      }
      if (expired()) {
        throw new TimestampUnavailableError(
          `时间戳阶段超过外层预算 ${policy.deadlineMs}ms，按失败关闭中止`, { attempts, code: 'tsa_deadline' });
      }
      const attemptStart = now();
      try {
        const result = await request(endpoint, imprint, { timeoutMs: policy.timeoutMs, signal });
        const elapsedMs = now() - started;
        return {
          ok: true,
          token: result.token,
          tsa: result.tsa ?? endpoint.id,
          endpoint: endpoint.url,
          issuedAt: result.issuedAt ?? now(),
          attempts,
          attemptCountUsed: attempts.length + 1,
          elapsedMs,
        };
      } catch (err) {
        attempts.push({
          tsa: endpoint.id,
          attempt: attempt + 1,
          atMs: now() - started,
          requestMs: now() - attemptStart,
          error: err?.message ?? String(err),
        });
      }
      // 本端点还有重试：确定性退避（受外层 deadline 约束，不超额等待）。
      if (attempt < attemptCount(policy) - 1) {
        const wait = Math.min(backoffDelayMs(attempt, policy), Math.max(0, deadlineAt - now()));
        if (wait > 0) await sleep(wait);
      }
    }
  }

  throw new TimestampUnavailableError(
    `全部 ${policy.endpoints.length} 个时间戳服务均不可用（共 ${attempts.length} 次尝试）；`
    + '按策略不得跳过时间戳签名，构建中止并告警',
    { attempts, code: 'tsa_unavailable' });
}

// ---- 最小 RFC 3161 TimeStampReq DER 构造（仅请求体；响应 CMS 验签由平台原生工具/注入校验器完成）----
//
// TimeStampReq ::= SEQUENCE {
//   version INTEGER 1,
//   messageImprint MessageImprint ::= SEQUENCE {
//     hashAlgorithm AlgorithmIdentifier ::= SEQUENCE { OID sha256 (2.16.840.1.101.3.4.2.1), NULL },
//     hashedMessage OCTET STRING
//   },
//   certReq BOOLEAN DEFAULT TRUE
// }
const OID_SHA256 = Buffer.from([0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);

function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function derTlv(tag, value) {
  return Buffer.concat([Buffer.from([tag]), derLen(value.length), value]);
}
function derOid(oidBytes) {
  return derTlv(0x06, oidBytes);
}
function derNull() { return Buffer.from([0x05, 0x00]); }
function derInteger(n) { return derTlv(0x02, Buffer.from([n])); }
function derOctetString(buf) { return derTlv(0x04, buf); }
function derBoolean(v) { return derTlv(0x01, Buffer.from([v ? 0xff : 0x00])); }

export function buildTimestampRequest(imprintHash) {
  const hash = Buffer.isBuffer(imprintHash) ? imprintHash : Buffer.from(String(imprintHash), 'hex');
  const algId = derTlv(0x30, Buffer.concat([derOid(OID_SHA256), derNull()]));
  const imprint = derTlv(0x30, Buffer.concat([algId, derOctetString(hash)]));
  const body = Buffer.concat([derInteger(1), imprint, derBoolean(true)]);
  return derTlv(0x30, body);
}

// 生产用 HTTP 传输：POST  DER 请求到 TSA，超时由 AbortController 控制。
// 真实环境里 Windows/macOS 的签名工具自带 RFC3161+CMS 处理；这个适配器供自研流水线/跨平台封装使用。
export async function rfc3161Request(endpoint, imprint, { timeoutMs = TSA_POLICY.timeoutMs } = {}) {
  const isHttps = endpoint.url.startsWith('https:');
  const transport = isHttps ? await import('node:https') : await import('node:http');
  const payload = buildTimestampRequest(imprint);
  return await new Promise((resolve, reject) => {
    const req = transport.request(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/timestamp-query',
        'Content-Length': payload.length,
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const token = Buffer.concat(chunks);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`TSA HTTP ${res.statusCode}`));
          return;
        }
        if (token.length < 16 || token[0] !== 0x30) {
          reject(new Error('TSA 响应不是合法 DER TimeStampResp'));
          return;
        }
        resolve({ token, tsa: endpoint.id });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`TSA 请求超时 ${timeoutMs}ms`)));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// ---- 时间戳结论判定（把问题 2 与问题 1 串起来）----

export const TS_REASON = Object.freeze({
  ok: 'timestamp_ok',
  missing: 'missing_timestamp',
  badToken: 'timestamp_bad_token',
  untrustedTsa: 'tsa_not_trusted',
  future: 'timestamp_in_future',
  afterCertExpiry: 'timestamp_after_cert_expiry',
  beforeCertValidity: 'timestamp_before_cert_validity',
});

// 校验一条带时间戳的签名记录。
// 关键语义：对「已发布包」做验证时，证书是否过期要看【时间戳时刻】是否在证书有效期内，
// 而不是看验证当下 —— 这正是时间戳的意义。构建准入仍用 cert-policy 看「现在剩余天数」。
//
// input:
//   timestamp: { token, tsa, issuedAt } | null   (issuedAt 为毫秒)
//   trustedTsaIds: string[]                      (可信 TSA 标识/链指纹集合)
//   certWindow: { notBeforeMs, notAfterMs }     (签名证书有效期)
//   now: 验证时刻毫秒（仅用于未来偏移检查；结论对 now 不敏感，可注入固定值做重放）
export function evaluateTimestampedSignature({
  timestamp,
  trustedTsaIds = [],
  certWindow = {},
  now = () => Date.now(),
  maxFutureSkewMs = TSA_POLICY.maxFutureSkewMs,
} = {}) {
  const nowMs = typeof now === 'function' ? now() : now;
  if (!timestamp) return { ok: false, decision: 'abort', reason: TS_REASON.missing };
  if (!timestamp.token) return { ok: false, decision: 'abort', reason: TS_REASON.badToken };

  const tsaId = timestamp.tsa ?? timestamp.tsaId ?? '';
  if (trustedTsaIds.length > 0 && !trustedTsaIds.includes(tsaId)) {
    return { ok: false, decision: 'abort', reason: TS_REASON.untrustedTsa, tsa: tsaId };
  }

  const issuedAt = Number(timestamp.issuedAt);
  if (!Number.isFinite(issuedAt)) {
    return { ok: false, decision: 'abort', reason: TS_REASON.badToken };
  }
  if (issuedAt > nowMs + maxFutureSkewMs) {
    return { ok: false, decision: 'abort', reason: TS_REASON.future, issuedAt, nowMs };
  }

  const nb = Number(certWindow.notBeforeMs);
  const na = Number(certWindow.notAfterMs);
  if (Number.isFinite(nb) && issuedAt < nb) {
    return { ok: false, decision: 'abort', reason: TS_REASON.beforeCertValidity, issuedAt };
  }
  // 时间戳晚于证书到期：签名实际发生在证书失效之后，时间戳救不回来。
  if (Number.isFinite(na) && issuedAt > na) {
    return { ok: false, decision: 'abort', reason: TS_REASON.afterCertExpiry, issuedAt, notAfterMs: na };
  }

  return {
    ok: true,
    decision: 'pass',
    reason: TS_REASON.ok,
    tsa: tsaId,
    issuedAt,
    anchoredWithinCertWindow: true,
  };
}
