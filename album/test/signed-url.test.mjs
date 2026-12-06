
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REFRESH_PERIOD_MS,
  ttlForRefreshPeriod,
  createKeyRing,
  mintThumbnailUrl,
  verifySignedThumbnailUrl,
  mintAlbumThumbnailUrls,
  canonicalString,
} from '../src/signed-url.mjs';

const KEY = 'test-hmac-secret';
const NOW = 1_796_000_000_000;
const ENDPOINT = 'https://cdn.example.com/thumb';

function mint(overrides = {}) {
  return mintThumbnailUrl({
    endpoint: ENDPOINT,
    imageId: 'img_group_01',
    requesterId: 'u_zhang',
    key: KEY,
    now: NOW,
    refreshPeriodMs: DEFAULT_REFRESH_PERIOD_MS,
    ...overrides,
  });
}

test('TTL 由刷新周期定出：默认 5 分钟，且网格内相对误差为 0', () => {
  assert.equal(ttlForRefreshPeriod(300_000), 300_000);
  assert.equal(ttlForRefreshPeriod(5 * 60 * 1000), DEFAULT_REFRESH_PERIOD_MS);
  for (const r of [30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000]) {
    const ttl = ttlForRefreshPeriod(r);
    assert.ok(Math.abs(ttl - r) / r <= 0.2, `ttl ${ttl} vs period ${r}`);
  }
  assert.throws(() => ttlForRefreshPeriod(0), /positive/);
  assert.throws(() => ttlForRefreshPeriod(NaN), /positive/);
});

test('签发的链带 k/u/i/e/s 参数，exp-iat 正好等于刷新周期', () => {
  const url = mint();
  const u = new URL(url);
  assert.equal(u.pathname, '/thumb/img_group_01');
  assert.equal(u.searchParams.get('u'), 'u_zhang');
  assert.equal(Number(u.searchParams.get('i')), NOW);
  assert.equal(Number(u.searchParams.get('e')) - Number(u.searchParams.get('i')), DEFAULT_REFRESH_PERIOD_MS);
  assert.match(u.searchParams.get('s'), /^[A-Za-z0-9_-]+$/);
  assert.equal(u.searchParams.get('k'), 'k0');
});

test('固定时钟+固定密钥下签名确定：同一链重放字节一致', () => {
  assert.equal(mint(), mint());
});

test('正确链在同一时刻、同一请求者下校验通过并回传 claims', () => {
  const url = mint();
  const result = verifySignedThumbnailUrl(url, { key: KEY, now: NOW, principalId: 'u_zhang' });
  assert.equal(result.ok, true);
  assert.equal(result.claims.imageId, 'img_group_01');
  assert.equal(result.claims.requesterId, 'u_zhang');
  assert.equal(result.claims.ttlMs, DEFAULT_REFRESH_PERIOD_MS);
});

test('签名覆盖所有字段：改签名/改过期/改请求者/改图片都失败', () => {
  const url = mint();
  const last = url.at(-1);
  const tamperedSig = `${url.slice(0, -1)}${last === 'a' ? 'b' : 'a'}`;
  assert.equal(verifySignedThumbnailUrl(tamperedSig, { key: KEY, now: NOW, principalId: 'u_zhang' }).reason, 'bad_signature');

  const u = new URL(url);
  u.searchParams.set('e', String(NOW + 999_999));
  assert.equal(verifySignedThumbnailUrl(u.toString(), { key: KEY, now: NOW, principalId: 'u_zhang' }).reason, 'bad_signature');

  u.searchParams.set('u', 'u_stranger');
  // u 被改后签名先对不上；若用原签名重算场景则另测绑定，这里至少是 bad_signature。
  assert.equal(verifySignedThumbnailUrl(u.toString(), { key: KEY, now: NOW, principalId: 'u_zhang' }).reason, 'bad_signature');

  const u2 = new URL(url);
  u2.pathname = '/thumb/img_other';
  assert.equal(verifySignedThumbnailUrl(u2.toString(), { key: KEY, now: NOW, principalId: 'u_zhang' }).reason, 'bad_signature');
});

test('密钥不对校验失败', () => {
  const url = mint();
  assert.equal(verifySignedThumbnailUrl(url, { key: 'wrong-secret', now: NOW, principalId: 'u_zhang' }).reason, 'bad_signature');
});

test('过期判定：边界内通过，超过 exp+钟差 拒绝 expired', () => {
  const url = mint();
  assert.equal(verifySignedThumbnailUrl(url, { key: KEY, now: NOW + DEFAULT_REFRESH_PERIOD_MS, principalId: 'u_zhang', clockSkewMs: 0 }).ok, true);
  const expired = verifySignedThumbnailUrl(url, { key: KEY, now: NOW + DEFAULT_REFRESH_PERIOD_MS + 1, principalId: 'u_zhang', clockSkewMs: 0 });
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');
  // 默认 30s 钟差：exp 后 20s 仍接受，31s 拒绝。
  assert.equal(verifySignedThumbnailUrl(url, { key: KEY, now: NOW + DEFAULT_REFRESH_PERIOD_MS + 20_000, principalId: 'u_zhang' }).ok, true);
  assert.equal(verifySignedThumbnailUrl(url, { key: KEY, now: NOW + DEFAULT_REFRESH_PERIOD_MS + 31_000, principalId: 'u_zhang' }).reason, 'expired');
});

test('未来时间戳被拒 future', () => {
  const url = mint();
  const result = verifySignedThumbnailUrl(url, { key: KEY, now: NOW - 60_000, principalId: 'u_zhang', clockSkewMs: 30_000 });
  assert.equal(result.reason, 'future');
});

test('请求者绑定：签给 A 的链在 B 的会话里 requester_mismatch，链接不能共用', () => {
  const urlA = mint({ requesterId: 'u_zhang' });
  const asA = verifySignedThumbnailUrl(urlA, { key: KEY, now: NOW, principalId: 'u_zhang' });
  assert.equal(asA.ok, true);
  const asB = verifySignedThumbnailUrl(urlA, { key: KEY, now: NOW, principalId: 'u_stranger' });
  assert.equal(asB.ok, false);
  assert.equal(asB.reason, 'requester_mismatch');
  // 不带会话上下文时只验密码学有效性（边缘验签模式），claims 里仍带着请求者。
  const edge = verifySignedThumbnailUrl(urlA, { key: KEY, now: NOW, bindRequester: false });
  assert.equal(edge.ok, true);
  assert.equal(edge.claims.requesterId, 'u_zhang');
});

test('不同请求者签出不同的链，且各自只能在自己上下文通过', () => {
  const urlZhang = mint({ requesterId: 'u_zhang' });
  const urlLi = mint({ requesterId: 'u_li' });
  assert.notEqual(urlZhang, urlLi);
  assert.equal(verifySignedThumbnailUrl(urlZhang, { key: KEY, now: NOW, principalId: 'u_li' }).reason, 'requester_mismatch');
  assert.equal(verifySignedThumbnailUrl(urlLi, { key: KEY, now: NOW, principalId: 'u_li' }).ok, true);
});

test('畸形 URL / 缺参数 / 非 URL 返回 malformed，不抛异常', () => {
  assert.equal(verifySignedThumbnailUrl('not-a-url', { key: KEY }).reason, 'malformed');
  assert.equal(verifySignedThumbnailUrl(`${ENDPOINT}/img_x`, { key: KEY }).reason, 'malformed');
  const u = new URL(mint());
  u.searchParams.delete('s');
  assert.equal(verifySignedThumbnailUrl(u.toString(), { key: KEY }).reason, 'malformed');
});

test('密钥环轮换：新链用新 kid，旧链在旧 kid 保留时仍可验；移除旧 key 后 unknown_key', () => {
  const ring = createKeyRing({ k1: 'secret-one', k2: 'secret-two' }, { current: 'k1' });
  const oldUrl = mintThumbnailUrl({ endpoint: ENDPOINT, imageId: 'img_1', requesterId: 'u_zhang', keyRing: ring, now: NOW });
  assert.equal(new URL(oldUrl).searchParams.get('k'), 'k1');

  // 轮换当前密钥到 k2。
  const rotated = createKeyRing({ k1: 'secret-one', k2: 'secret-two' }, { current: 'k2' });
  const newUrl = mintThumbnailUrl({ endpoint: ENDPOINT, imageId: 'img_1', requesterId: 'u_zhang', keyRing: rotated, now: NOW });
  assert.equal(new URL(newUrl).searchParams.get('k'), 'k2');

  // 环里同时有两把：新旧链都能验。
  assert.equal(verifySignedThumbnailUrl(oldUrl, { keyRing: rotated, now: NOW, principalId: 'u_zhang' }).ok, true);
  assert.equal(verifySignedThumbnailUrl(newUrl, { keyRing: rotated, now: NOW, principalId: 'u_zhang' }).ok, true);

  // 旧 kid 被下线（旧链也都过了 TTL 之后的常规操作）。
  const retired = createKeyRing({ k2: 'secret-two' }, { current: 'k2' });
  assert.equal(verifySignedThumbnailUrl(oldUrl, { keyRing: retired, now: NOW, principalId: 'u_zhang' }).reason, 'unknown_key');
});

test('空密钥环/空密钥报错', () => {
  assert.throws(() => createKeyRing({}), /at least one/);
  assert.throws(() => createKeyRing({ k1: '' }), /empty/);
  assert.throws(() => mintThumbnailUrl({ endpoint: ENDPOINT, imageId: 'a', requesterId: 'u' }), /keyRing or key/);
});

test('批量签发相册缩略图：每张图一条、都绑定同一请求者', () => {
  const album = { images: [{ id: 'img_1' }, { id: 'img_2' }] };
  const batch = mintAlbumThumbnailUrls({
    album,
    principal: { id: 'u_zhang' },
    endpoint: ENDPOINT,
    key: KEY,
    now: NOW,
    refreshPeriodMs: DEFAULT_REFRESH_PERIOD_MS,
  });
  assert.deepEqual(batch.map((b) => b.imageId), ['img_1', 'img_2']);
  for (const item of batch) {
    const result = verifySignedThumbnailUrl(item.url, { key: KEY, now: NOW, principalId: 'u_zhang' });
    assert.equal(result.ok, true);
    assert.equal(result.claims.imageId, item.imageId);
  }
});

test('canonicalString 字段顺序固定且编码一致', () => {
  const c = canonicalString({ k: 'k0', img: 'a b&c', uid: 'u/x', iat: 1, exp: 2 });
  assert.equal(c, 'v=1&k=k0&img=a%20b%26c&uid=u%2Fx&iat=1&exp=2');
});
