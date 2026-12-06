
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accessibleUserIds,
  canAccessAlbum,
  normalizePrincipal,
  findAlbum,
  authorizeAlbum,
  decisionHttpStatus,
  compareImageOrder,
  orderedImages,
  visibleImageIds,
  imageBelongsToAlbum,
  listAlbumImages,
} from '../src/access.mjs';

const club = {
  id: 'alb_club',
  ownerId: 'u_lead',
  members: ['u_zhang', { userId: 'u_li' }, 'u_photographer'],
  images: [
    { id: 'img_3', order: 3 },
    { id: 'img_1', order: 1 },
    { id: 'img_2', order: 2, albumId: 'alb_club' },
    { id: 'img_stray', order: 4, albumId: 'alb_other' },
  ],
};

test('可访问名单 = 所有者 + 成员，对象形式成员也认', () => {
  const ids = accessibleUserIds(club);
  assert.deepEqual([...ids].sort(), ['u_lead', 'u_li', 'u_photographer', 'u_zhang']);
});

test('名单判定：在名单里放行，不在就拒', () => {
  assert.equal(canAccessAlbum(club, 'u_zhang'), true);
  assert.equal(canAccessAlbum(club, 'u_lead'), true);
  assert.equal(canAccessAlbum(club, 'u_stranger'), false);
  assert.equal(canAccessAlbum(club, ''), false);
  assert.equal(canAccessAlbum(club, null), false);
  assert.equal(canAccessAlbum(null, 'u_zhang'), false);
});

test('principal 归一化：匿名/未认证没有身份', () => {
  assert.deepEqual(normalizePrincipal({ id: 'u_1' }), { id: 'u_1' });
  assert.deepEqual(normalizePrincipal({ userId: 'u_2' }), { id: 'u_2' });
  assert.equal(normalizePrincipal({ id: 'u_3', authenticated: false }), null);
  assert.equal(normalizePrincipal(null), null);
  assert.equal(normalizePrincipal({}), null);
});

test('albums 支持数组 / Map / 普通对象', () => {
  assert.equal(findAlbum([club], 'alb_club')?.id, 'alb_club');
  const map = new Map([['alb_club', club]]);
  assert.equal(findAlbum(map, 'alb_club')?.ownerId, 'u_lead');
  assert.equal(findAlbum({ alb_club: club }, 'alb_club'), club);
  assert.equal(findAlbum([club], 'nope'), undefined);
});

test('授权：未认证 / 相册不存在 / 不在名单 三种拒绝分得清', () => {
  assert.equal(authorizeAlbum({ albumId: 'alb_club', principal: null }, [club]).reason, 'unauthenticated');
  assert.equal(authorizeAlbum({ albumId: 'missing', principal: { id: 'u_zhang' } }, [club]).reason, 'missing_album');
  const denied = authorizeAlbum({ albumId: 'alb_club', principal: { id: 'u_stranger' } }, [club]);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'forbidden');
  assert.equal(denied.userId, 'u_stranger');
  const allowed = authorizeAlbum({ albumId: 'alb_club', principal: { id: 'u_li' } }, [club]);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.album, club);
});

test('身份只取自会话 principal，请求体里夹带的 userId 不采信', () => {
  // 攻击构造：请求体自称 u_lead，会话其实是 u_stranger。
  const decision = authorizeAlbum(
    { albumId: 'alb_club', userId: 'u_lead', uid: 'u_lead', principal: { id: 'u_stranger', authenticated: true } },
    [club],
  );
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'forbidden');
});

test('HTTP 状态映射：401/404/403/200', () => {
  assert.equal(decisionHttpStatus({ ok: true }), 200);
  assert.equal(decisionHttpStatus({ ok: false, reason: 'unauthenticated' }), 401);
  assert.equal(decisionHttpStatus({ ok: false, reason: 'missing_album' }), 404);
  assert.equal(decisionHttpStatus({ ok: false, reason: 'forbidden' }), 403);
});

test('图片按 order 排序，不依赖插入顺序', () => {
  assert.deepEqual(orderedImages(club).map((i) => i.id), ['img_1', 'img_2', 'img_3', 'img_stray']);
});

test('可见集合是排序后的 id 列表，重放稳定', () => {
  assert.deepEqual(visibleImageIds(club), ['img_1', 'img_2', 'img_3', 'img_stray']);
  assert.deepEqual(visibleImageIds(club), visibleImageIds({ ...club, images: [...club.images].reverse() }));
});

test('图片归属核对：自带 albumId 不一致就不算当前相册', () => {
  assert.equal(imageBelongsToAlbum({ id: 'a', albumId: 'alb_club' }, 'alb_club'), true);
  assert.equal(imageBelongsToAlbum({ id: 'b', albumId: 'alb_other' }, 'alb_club'), false);
  assert.equal(imageBelongsToAlbum({ id: 'c' }, 'alb_club'), true);
});

test('列表取数：越权时返回空可见集合，且不泄露图片', () => {
  const result = listAlbumImages({ albumId: 'alb_club', principal: { id: 'u_stranger' } }, [club]);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'forbidden');
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.visibleImageIds, []);
});

test('列表取数：成员拿到有序列表与确定性可见集合', () => {
  const result = listAlbumImages({ albumId: 'alb_club', principal: { id: 'u_zhang' } }, [club]);
  assert.equal(result.ok, true);
  assert.equal(result.principalId, 'u_zhang');
  assert.deepEqual(result.images.map((i) => i.id), ['img_1', 'img_2', 'img_3', 'img_stray']);
  assert.deepEqual(result.visibleImageIds, ['img_1', 'img_2', 'img_3', 'img_stray']);
});

test('IDOR 复现：换相册标识拿别人的相册，修复后全部拒绝', () => {
  const stranger = { id: 'u_stranger' };
  const otherAlbum = { id: 'alb_other_photos', ownerId: 'u_victim', members: ['u_victim'] };
  const beforeFix = (albumId) => findAlbum([club, otherAlbum], albumId) !== undefined; // 旧逻辑只查存在
  assert.equal(beforeFix('alb_other_photos'), true); // 旧链路：标识存在 -> 放行
  const after = listAlbumImages({ albumId: 'alb_other_photos', principal: stranger }, [club, otherAlbum]);
  assert.equal(after.ok, false);
  assert.equal(after.reason, 'forbidden');
  assert.deepEqual(after.visibleImageIds, []);
});

test('同一份相册重放两次，可见集合逐元素相同', () => {
  const args = { albumId: 'alb_club', principal: { id: 'u_zhang' } };
  const a = listAlbumImages(args, [club]);
  const b = listAlbumImages({ ...args }, [club]);
  assert.deepEqual(a.visibleImageIds, b.visibleImageIds);
});

test('compareImageOrder：缺 order 的排在有 order 之后，再按 id', () => {
  assert.ok(compareImageOrder({ id: 'z', order: 1 }, { id: 'a', order: 2 }) < 0);
  assert.ok(compareImageOrder({ id: 'a' }, { id: 'b', order: 1 }) > 0);
  assert.ok(compareImageOrder({ id: 'b' }, { id: 'a' }) > 0);
});
