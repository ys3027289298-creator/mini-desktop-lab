
// 图片分享链接：创建、服务端解析、撤回。
//
// 事故链路的第五处：分享链接权限永久、没有回收入口，链接一旦发出去就永远能打开。
// 修法是给服务端分享状态加撤回：revoke 之后 resolve 立即返回 revoked，
// 判定只认服务端这份状态——客户端缓存里有没有图片副本、删不删缓存都不影响。
//
// 分享本身仍是“能力链接”（拿到 token 就能看这一张图，不要求是相册成员），
// 这是分享的语义；但它的生命周期现在由所有者可控，撤回是即时的服务端动作。

import crypto from 'node:crypto';

function defaultToken() {
  return crypto.randomBytes(18).toString('base64url');
}

export function createShareStore({ randomToken = defaultToken } = {}) {
  const shares = new Map();

  return {
    // 测试/巡检用：当前服务端持有的分享数。
    size() {
      return shares.size;
    },

    createShare({ imageId, albumId = null, ownerId, now = Date.now(), token } = {}) {
      if (imageId === undefined || imageId === null || String(imageId) === '') {
        throw new RangeError('imageId is required');
      }
      if (ownerId === undefined || ownerId === null || String(ownerId) === '') {
        throw new RangeError('ownerId is required');
      }
      const shareToken = token ?? randomToken();
      if (shares.has(String(shareToken))) {
        throw new Error('share token collision');
      }
      const record = {
        token: String(shareToken),
        imageId: String(imageId),
        albumId: albumId === null || albumId === undefined ? null : String(albumId),
        ownerId: String(ownerId),
        createdAt: Number(now),
        revoked: false,
        revokedAt: null,
        accessCount: 0,
      };
      shares.set(record.token, record);
      return { ok: true, share: { ...record } };
    },

    get(token) {
      const record = shares.get(String(token));
      return record ? { ...record } : null;
    },

    // 撤回：只有分享的创建者（所有者）能撤。撤回是状态翻转，下一次解析立即生效。
    revokeShare(token, { principal, now = Date.now() } = {}) {
      const record = shares.get(String(token));
      if (!record) return { ok: false, reason: 'not_found' };
      const requesterId = principal?.id ?? principal?.userId;
      if (requesterId === undefined || requesterId === null || String(requesterId) !== record.ownerId) {
        return { ok: false, reason: 'forbidden' };
      }
      if (record.revoked) return { ok: false, reason: 'already_revoked', share: { ...record } };
      record.revoked = true;
      record.revokedAt = Number(now);
      return { ok: true, share: { ...record } };
    },

    // 打开分享链接时的服务端判定。每次都查状态，不缓存“有效”结论。
    resolveShare(token) {
      const record = shares.get(String(token));
      if (!record) return { ok: false, reason: 'not_found' };
      if (record.revoked) {
        return { ok: false, reason: 'revoked', revokedAt: record.revokedAt };
      }
      record.accessCount += 1;
      return { ok: true, share: { ...record } };
    },

    // 分享取图的入口判定：服务端说不行就不行，与客户端本地缓存无关。
    accessShareImage(token) {
      const decision = this.resolveShare(token);
      if (!decision.ok) return decision;
      return {
        ok: true,
        imageId: decision.share.imageId,
        albumId: decision.share.albumId,
        token: decision.share.token,
        accessCount: decision.share.accessCount,
      };
    },
  };
}
