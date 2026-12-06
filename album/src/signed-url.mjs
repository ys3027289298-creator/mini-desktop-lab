
// 缩略图直链签名。
//
// 事故链路的第二处：缩略图地址是长期有效的裸链，不带签名，知道地址就能直接下载，
// 列表接口的越权修了也挡不住链接外流。
//
// 修法：直链带 HMAC-SHA256 签名，签名覆盖图片、请求者、签发时间、过期时间和密钥版本。
//   - 过期时长不是拍脑袋的常量，而是由列表刷新周期定出：ttl = refreshPeriod，
//     列表每隔一个刷新周期重新拉取并重新签发，旧链到期即废；
//   - 签名里带请求者 id，验签时再和当前会话身份比对，链接换个人用直接 requester_mismatch；
//   - key ring 带 kid，支持密钥轮换：新链用新密钥，旧链在有效期内仍能用旧密钥验过。
//
// 这是“签名直链”路线的原语；和“全部走代理”的成本/边界对照见 album/README.md 与 bench/。

import crypto from 'node:crypto';

// 列表默认每 5 分钟刷新一次（桌面查看器的常见轮询/后台刷新节奏）。
export const DEFAULT_REFRESH_PERIOD_MS = 5 * 60 * 1000;
// 时钟偏移容差：客户端/CDN 与签发机的钟差，只放宽“是否已过期/未来”的判定，
// 不改变签名里的 exp-iat 有效期本身。
export const DEFAULT_CLOCK_SKEW_MS = 30_000;

// 签名有效期由列表刷新周期定出：一个周期。
// 调用方也可以显式传 ttlMs 覆盖，但验收按“ttl 与刷新周期的相对误差 ≤ 两成”核对。
export function ttlForRefreshPeriod(refreshPeriodMs) {
  const period = Number(refreshPeriodMs);
  if (!Number.isFinite(period) || period <= 0) {
    throw new RangeError('refreshPeriodMs must be a positive finite number');
  }
  return Math.round(period);
}

// 密钥环：kid -> secret。轮换时把新密钥加进来并切 current，旧 kid 保留到旧链全部过期。
export function createKeyRing(keys, { current = null } = {}) {
  const ring = new Map();
  for (const [kid, secret] of Object.entries(keys ?? {})) {
    if (secret === undefined || secret === null || String(secret) === '') {
      throw new Error(`signing key for kid=${kid} is empty`);
    }
    ring.set(String(kid), String(secret));
  }
  if (ring.size === 0) throw new Error('key ring must contain at least one key');
  const currentKeyId = current === null ? ring.keys().next().value : String(current);
  if (!ring.has(currentKeyId)) throw new Error(`current key id ${currentKeyId} is not in the ring`);
  return {
    currentKeyId,
    keyIds: [...ring.keys()],
    keyFor(kid) {
      if (kid === undefined || kid === null) return null;
      return ring.get(String(kid)) ?? null;
    },
  };
}

function hmac(secret, text) {
  return crypto.createHmac('sha256', secret).update(text, 'utf8').digest('base64url');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// 规范化待签名串：字段顺序固定，任何一个字段被改，重算签名都对不上。
// img/uid 在这里做百分号编码，和 URL 路径/查询里的编码保持同一套取值。
export function canonicalString(claims) {
  return [
    'v=1',
    `k=${claims.k}`,
    `img=${encodeURIComponent(claims.img)}`,
    `uid=${encodeURIComponent(claims.uid)}`,
    `iat=${claims.iat}`,
    `exp=${claims.exp}`,
  ].join('&');
}

function resolveRing({ keyRing, key }) {
  if (keyRing) return keyRing;
  if (key) return createKeyRing({ k0: key }, { current: 'k0' });
  return null;
}

// 签发一张缩略图直链。
// input: { endpoint, imageId, requesterId, keyRing|key, keyId?, now?, refreshPeriodMs?, ttlMs? }
export function mintThumbnailUrl(input) {
  const {
    endpoint,
    imageId,
    requesterId,
    keyRing,
    key,
    keyId,
    now = () => Date.now(),
    refreshPeriodMs = DEFAULT_REFRESH_PERIOD_MS,
    ttlMs,
  } = input ?? {};

  if (!endpoint) throw new RangeError('endpoint is required');
  if (imageId === undefined || imageId === null || String(imageId) === '') {
    throw new RangeError('imageId is required');
  }
  if (requesterId === undefined || requesterId === null || String(requesterId) === '') {
    throw new RangeError('requesterId is required');
  }
  const ring = resolveRing({ keyRing, key });
  if (!ring) throw new Error('a keyRing or key is required to sign');

  const kid = keyId ?? ring.currentKeyId;
  const secret = ring.keyFor(kid);
  if (!secret) throw new Error(`unknown signing key id ${kid}`);

  const at = typeof now === 'function' ? now() : now;
  const iat = Math.round(Number(at));
  if (!Number.isFinite(iat)) throw new RangeError('now must be a finite number or clock function');
  const ttl = ttlMs ?? ttlForRefreshPeriod(refreshPeriodMs);
  if (!Number.isFinite(ttl) || ttl <= 0) throw new RangeError('ttlMs must be positive');
  const exp = iat + Math.round(ttl);

  const claims = { v: 1, k: String(kid), img: String(imageId), uid: String(requesterId), iat, exp };
  const signature = hmac(secret, canonicalString(claims));

  const url = new URL(endpoint);
  // endpoint 给的是缩略图前缀（如 https://cdn.example.com/thumb/），图片 id 落在末段路径。
  const prefix = url.pathname.replace(/\/+$/, '');
  url.pathname = `${prefix}/${encodeURIComponent(claims.img)}`;
  url.search = '';
  url.hash = '';
  url.searchParams.set('k', claims.k);
  url.searchParams.set('u', claims.uid);
  url.searchParams.set('i', String(claims.iat));
  url.searchParams.set('e', String(claims.exp));
  url.searchParams.set('s', signature);
  return url.toString();
}

// 校验直链。options: { keyRing|key, now?, principalId?, clockSkewMs? }
// 传 principalId（当前会话身份）时，签名里的请求者必须和它一致，否则链接不可跨账号使用。
// 返回 { ok:true, claims } 或 { ok:false, reason }，reason 与既有 signature 模块风格对齐。
export function verifySignedThumbnailUrl(url, options = {}) {
  const {
    keyRing,
    key,
    now = () => Date.now(),
    principalId,
    clockSkewMs = DEFAULT_CLOCK_SKEW_MS,
    bindRequester = true,
  } = options;

  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  const encodedImage = segments[segments.length - 1] ?? '';
  let imageId;
  try {
    imageId = decodeURIComponent(encodedImage);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  const params = parsed.searchParams;
  const uid = params.get('u');
  const kid = params.get('k');
  const iat = Number(params.get('i'));
  const exp = Number(params.get('e'));
  const signature = params.get('s');

  if (!imageId || !uid || !signature || !Number.isInteger(iat) || !Number.isInteger(exp)) {
    return { ok: false, reason: 'malformed' };
  }

  const ring = resolveRing({ keyRing, key });
  if (!ring) return { ok: false, reason: 'no_key' };
  const secret = ring.keyFor(kid ?? ring.currentKeyId);
  if (!secret) return { ok: false, reason: 'unknown_key' };

  // 用 URL 里的字段重建规范化串再重算签名；任何字段被篡改都会在这里露馅。
  const claims = { v: 1, k: kid ?? ring.currentKeyId, img: imageId, uid, iat, exp };
  const expected = hmac(secret, canonicalString(claims));
  if (!safeEqual(expected, signature)) return { ok: false, reason: 'bad_signature' };

  const at = typeof now === 'function' ? now() : Number(now);
  if (!Number.isFinite(at)) return { ok: false, reason: 'bad_time' };
  if (iat - at > clockSkewMs) return { ok: false, reason: 'future' };
  if (at - exp > clockSkewMs) return { ok: false, reason: 'expired' };

  // 请求者绑定：直链是签给某个用户的，当前会话必须就是那个人。
  if (bindRequester && principalId !== undefined && principalId !== null
      && String(principalId) !== uid) {
    return { ok: false, reason: 'requester_mismatch' };
  }

  return {
    ok: true,
    claims: {
      imageId,
      requesterId: uid,
      keyId: claims.k,
      issuedAt: iat,
      expiresAt: exp,
      ttlMs: exp - iat,
    },
  };
}

// 给一个已通过 ACL 的相册批量签发缩略图链。调用方必须先 listAlbumImages/authorizeAlbum。
export function mintAlbumThumbnailUrls({ album, principal, endpoint, keyRing, key, now, refreshPeriodMs, ttlMs }) {
  const userId = principal?.id ?? principal?.userId;
  if (!userId) throw new RangeError('authenticated principal required');
  return (Array.isArray(album?.images) ? album.images : [])
    .map((image) => mintThumbnailUrl({
      endpoint,
      imageId: image.id,
      requesterId: userId,
      keyRing,
      key,
      now,
      refreshPeriodMs,
      ttlMs,
    }))
    .map((url, index) => ({ imageId: String(album.images[index].id), url }));
}
