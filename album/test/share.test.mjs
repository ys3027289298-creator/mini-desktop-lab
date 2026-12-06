
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShareStore } from '../src/share.mjs';

function storeWithFixedTokens() {
  let n = 0;
  return createShareStore({ randomToken: () => `tok_${String(++n).padStart(3, '0')}` });
}

test('创建分享：记录图片/相册/所有者/时间，初始未撤回', () => {
  const store = storeWithFixedTokens();
  const result = store.createShare({ imageId: 'img_03', albumId: 'alb_club', ownerId: 'u_zhang', now: 1000 });
  assert.equal(result.ok, true);
  assert.equal(result.share.token, 'tok_001');
  assert.equal(result.share.imageId, 'img_03');
  assert.equal(result.share.ownerId, 'u_zhang');
  assert.equal(result.share.createdAt, 1000);
  assert.equal(result.share.revoked, false);
  assert.equal(result.share.revokedAt, null);
  assert.equal(store.size(), 1);
});

test('创建缺 imageId/ownerId 抛错', () => {
  const store = storeWithFixedTokens();
  assert.throws(() => store.createShare({ ownerId: 'u_zhang' }), /imageId/);
  assert.throws(() => store.createShare({ imageId: 'i' }), /ownerId/);
});

test('有效链接可反复解析，访问计数累加（重放稳定）', () => {
  const store = storeWithFixedTokens();
  const { token } = store.createShare({ imageId: 'img_03', ownerId: 'u_zhang' }).share;
  const r1 = store.resolveShare(token);
  const r2 = store.resolveShare(token);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.share.accessCount, 2);
  assert.equal(store.accessShareImage(token).imageId, 'img_03');
});

test('未知 token 解析为 not_found', () => {
  const store = storeWithFixedTokens();
  assert.equal(store.resolveShare('nope').reason, 'not_found');
  assert.equal(store.revokeShare('nope', { principal: { id: 'u_zhang' } }).reason, 'not_found');
});

test('所有者撤回后链接立即失效：resolve 与 access 都返回 revoked', () => {
  const store = storeWithFixedTokens();
  const { token } = store.createShare({ imageId: 'img_03', ownerId: 'u_zhang', now: 1000 }).share;
  const revoked = store.revokeShare(token, { principal: { id: 'u_zhang' }, now: 2000 });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.share.revoked, true);
  assert.equal(revoked.share.revokedAt, 2000);

  const resolved = store.resolveShare(token);
  assert.equal(resolved.ok, false);
  assert.equal(resolved.reason, 'revoked');
  assert.equal(resolved.revokedAt, 2000);
  assert.equal(store.accessShareImage(token).reason, 'revoked');
});

test('非所有者不能撤回；撤回被拒后链接仍可访问', () => {
  const store = storeWithFixedTokens();
  const { token } = store.createShare({ imageId: 'img_03', ownerId: 'u_zhang' }).share;
  const attempt = store.revokeShare(token, { principal: { id: 'u_stranger' } });
  assert.equal(attempt.ok, false);
  assert.equal(attempt.reason, 'forbidden');
  assert.equal(store.resolveShare(token).ok, true);
  // 没有 principal 也不能撤。
  assert.equal(store.revokeShare(token).reason, 'forbidden');
});

test('重复撤回返回 already_revoked，状态保持', () => {
  const store = storeWithFixedTokens();
  const { token } = store.createShare({ imageId: 'img_03', ownerId: 'u_zhang' }).share;
  assert.equal(store.revokeShare(token, { principal: { id: 'u_zhang' } }).ok, true);
  const again = store.revokeShare(token, { principal: { id: 'u_zhang' } });
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'already_revoked');
});

test('失效判断依赖服务端状态：客户端缓存里有副本也不能放行', () => {
  const store = storeWithFixedTokens();
  const { token } = store.createShare({ imageId: 'img_03', ownerId: 'u_zhang' }).share;

  // 客户端本地缓存了图片字节（事故里的查看器缓存）。
  const clientCache = new Map([[`share:${token}`, Buffer.from('cached-image-bytes')]]);
  const clientOpen = (t) => {
    // 客户端打开分享时必须先问服务端；这里模拟正确实现的门禁顺序。
    const gate = store.accessShareImage(t);
    if (!gate.ok) return { opened: false, reason: gate.reason, cachedBytes: clientCache.get(`share:${t}`)?.length ?? 0 };
    return { opened: true, imageId: gate.imageId };
  };

  assert.equal(clientOpen(token).opened, true);
  store.revokeShare(token, { principal: { id: 'u_zhang' } });
  const after = clientOpen(token);
  assert.equal(after.opened, false);
  assert.equal(after.reason, 'revoked');
  // 客户端缓存字节还在（20 字节），但门禁不让用——安全不依赖删缓存。
  assert.equal(after.cachedBytes, 'cached-image-bytes'.length);
});

test('固定 token 注入下两次创建/解析的重放结果一致', () => {
  const s1 = storeWithFixedTokens();
  const a = s1.createShare({ imageId: 'i', ownerId: 'o', now: 1 }).share.token;
  const s2 = storeWithFixedTokens();
  const b = s2.createShare({ imageId: 'i', ownerId: 'o', now: 1 }).share.token;
  assert.equal(a, b);
});
