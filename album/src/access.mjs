
// 相册资源访问控制。
//
// 事故链路的第一处：列表接口按客户端传来的相册标识查询，服务端只校验“相册存在”，
// 不校验“这个相册跟当前请求者有没有关系”。把标识换成别人的相册 id，列表就吐出来了。
//
// 修法把越权校验落在资源本身：相册带着一份可访问名单（owner + members），
// 判定式就是 prompt 里那句——请求者身份必须出现在资源的可访问名单里：
//
//     canAccess(album, principal.id) === (principal.id ∈ album.accessList)
//
// 注意身份只来自服务端会话构造的 principal，请求体里的 userId/uid 一律不采信。

export const AUTHZ_REASON = Object.freeze({
  UNAUTHENTICATED: 'unauthenticated',
  MISSING_ALBUM: 'missing_album',
  FORBIDDEN: 'forbidden',
});

// 资源上的可访问名单：所有者必然在名单里，成员由资源显式登记。
// 名单是服务端数据，客户端传什么都改不了它。
export function accessibleUserIds(album) {
  const ids = new Set();
  if (!album || typeof album !== 'object') return ids;
  if (album.ownerId !== undefined && album.ownerId !== null && String(album.ownerId) !== '') {
    ids.add(String(album.ownerId));
  }
  for (const member of album.members ?? album.accessList ?? []) {
    if (member === undefined || member === null || String(member) === '') continue;
    // 名单条目既可以是用户 id，也可以是 { userId } 形式。
    const id = typeof member === 'object' ? member.userId ?? member.id : member;
    if (id !== undefined && id !== null && String(id) !== '') ids.add(String(id));
  }
  return ids;
}

// 核心判定：请求者身份是否出现在资源的可访问名单里。
export function canAccessAlbum(album, userId) {
  if (userId === undefined || userId === null || String(userId) === '') return false;
  return accessibleUserIds(album).has(String(userId));
}

// 会话上下文归一化。匿名/未认证上下文拿不到身份，不能走任何相册通道。
export function normalizePrincipal(principal) {
  if (!principal || typeof principal !== 'object') return null;
  if (principal.authenticated === false) return null;
  const id = principal.id ?? principal.userId ?? principal.uid;
  if (id === undefined || id === null || String(id) === '') return null;
  return { id: String(id) };
}

// albums 支持 Map / 数组 / 以 id 为键的普通对象，方便在测试和服务端存储间复用。
export function findAlbum(albums, albumId) {
  if (albums === undefined || albums === null) return undefined;
  const key = String(albumId);
  if (albums instanceof Map) return albums.get(key) ?? albums.get(albumId);
  if (Array.isArray(albums)) {
    return albums.find((album) => album && String(album.id) === key) ?? undefined;
  }
  if (typeof albums === 'object') return albums[key] ?? albums[albumId];
  return undefined;
}

// 列表接口的入口判定。request = { albumId, principal }。
// 返回结构化结果而不是抛异常：越权是正常业务分支，调用方据此回 403/404。
export function authorizeAlbum(request, albums) {
  const principal = normalizePrincipal(request?.principal);
  if (!principal) {
    return { ok: false, reason: AUTHZ_REASON.UNAUTHENTICATED };
  }
  const album = findAlbum(albums, request?.albumId);
  if (!album) {
    return { ok: false, reason: AUTHZ_REASON.MISSING_ALBUM, albumId: request?.albumId ?? null };
  }
  if (!canAccessAlbum(album, principal.id)) {
    return {
      ok: false,
      reason: AUTHZ_REASON.FORBIDDEN,
      albumId: String(album.id),
      userId: principal.id,
    };
  }
  return { ok: true, album, principal };
}

// HTTP 边界状态码。缺资源与无权访问在严格语义上分开；
// 若不想让攻击者靠 404/403 差异枚举相册 id，网关层可把两种拒绝统一映射成 404。
export function decisionHttpStatus(decision) {
  if (!decision || decision.ok) return 200;
  switch (decision.reason) {
    case AUTHZ_REASON.UNAUTHENTICATED:
      return 401;
    case AUTHZ_REASON.MISSING_ALBUM:
      return 404;
    case AUTHZ_REASON.FORBIDDEN:
      return 403;
    default:
      return 400;
  }
}

// 看图顺序：显式 order 优先，其次 id 字典序。不依赖插入顺序，重放稳定。
export function compareImageOrder(a, b) {
  const oa = Number.isInteger(a?.order) ? a.order : null;
  const ob = Number.isInteger(b?.order) ? b.order : null;
  if (oa !== null && ob !== null && oa !== ob) return oa - ob;
  if (oa !== null && ob === null) return -1;
  if (oa === null && ob !== null) return 1;
  const ia = String(a?.id ?? '');
  const ib = String(b?.id ?? '');
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

export function orderedImages(album) {
  return Array.isArray(album?.images) ? [...album.images].sort(compareImageOrder) : [];
}

// 可见集合：按 id 排序的数组，专门给“同一份相册重放两次结果一致”做集合比对。
export function visibleImageIds(album) {
  return orderedImages(album).map((image) => String(image.id)).sort();
}

export function imageBelongsToAlbum(image, albumId) {
  if (!image) return false;
  // 图片自身带 albumId 时以它为准（防止合并列表里混进别的相册的图）；
  // 不带就认为来自当前相册的 images 数组。
  return image.albumId === undefined || image.albumId === null
    ? true
    : String(image.albumId) === String(albumId);
}

// 列表取数：先过资源 ACL，再给有序图片与确定性可见集合。
// 旧链路在“相册存在”这一步就返回了；新链路多出来的、也是关键的一步是名单判定。
export function listAlbumImages(request, albums) {
  const decision = authorizeAlbum(request, albums);
  if (!decision.ok) {
    return {
      ok: false,
      reason: decision.reason,
      albumId: request?.albumId ?? null,
      images: [],
      visibleImageIds: [],
    };
  }
  const images = orderedImages(decision.album);
  return {
    ok: true,
    reason: null,
    albumId: String(decision.album.id),
    principalId: decision.principal.id,
    images,
    visibleImageIds: visibleImageIds(decision.album),
  };
}
