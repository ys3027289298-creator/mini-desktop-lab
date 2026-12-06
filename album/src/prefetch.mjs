
// 查看器预取：相邻几张图的预取计划与带身份的执行通道。
//
// 事故链路的第四处：gallery.preload 只解决“取哪几个下标”，但旧预取请求走公共取图
// 接口、不带当前上下文，等于开了一条匿名通道——列表校验和签名都可能被这条旁路绕过。
// 另外预取窗口必须锁死在当前相册内，不能顺着下标滑到别的相册/合并列表里。
//
// 这里复用 gallery 的相邻窗口数学（radius=1 即当前+左右各一），在其上加两道约束：
//   1. 没有已认证 principal 就不出计划（匿名通道直接关闭）；
//   2. 候选只从当前相册的有序图片里产生，并逐张核对 albumId，越界的剔除。
// 执行时只走 authenticated-album 通道，transport 由上层注入（真实实现里会带上
// 签名直链/会话上下文），公共 public-image 通道不允许出现在预取请求里。

import { preload } from '../../gallery/src/gallery.mjs';
import { orderedImages, imageBelongsToAlbum } from './access.mjs';

export const PUBLIC_IMAGE_CHANNEL = 'public-image'; // 旧的公共取图通道，预取禁用
export const AUTHENTICATED_CHANNEL = 'authenticated-album';

export function principalIdOf(principal) {
  if (!principal || typeof principal !== 'object') return null;
  if (principal.authenticated === false) return null;
  const id = principal.id ?? principal.userId ?? principal.uid;
  return id === undefined || id === null || String(id) === '' ? null : String(id);
}

// 生成预取请求计划。
// input: { album, currentIndex?, currentImageId?, radius?, principal }
export function planPrefetch(input) {
  const { album, radius = 1, principal } = input ?? {};
  const userId = principalIdOf(principal);
  if (!userId) {
    return { ok: false, reason: 'unauthenticated', requests: [], skipped: [] };
  }
  if (!album || typeof album !== 'object' || !album.id) {
    return { ok: false, reason: 'missing_album', requests: [], skipped: [] };
  }

  const images = orderedImages(album);
  let currentIndex = Number.isInteger(input.currentIndex) ? input.currentIndex : null;
  if (currentIndex === null && input.currentImageId !== undefined) {
    currentIndex = images.findIndex((image) => String(image.id) === String(input.currentImageId));
  }
  if (currentIndex === null || currentIndex < 0 || currentIndex >= images.length) {
    return { ok: false, reason: 'bad_current_position', requests: [], skipped: [] };
  }

  // 复用 gallery 的窗口：[current-radius, current+radius] 且夹在 [0,total) 内。
  const indices = preload(currentIndex, images.length, { radius });
  const requests = [];
  const skipped = [];

  for (const index of indices) {
    const image = images[index];
    if (!imageBelongsToAlbum(image, album.id)) {
      skipped.push({ index, imageId: String(image?.id ?? ''), reason: 'out_of_album' });
      continue;
    }
    requests.push({
      channel: AUTHENTICATED_CHANNEL,
      principalId: userId,
      albumId: String(album.id),
      imageId: String(image.id),
      index,
      kind: 'thumbnail',
    });
  }

  return { ok: true, reason: null, requests, skipped };
}

// 预取执行：逐张走注入的认证 transport。任何缺身份/错通道的请求都不会被发出。
// transport: async (request) => result，测试里用 mock 记录调用。
export async function prefetchImages(requests, transport) {
  if (typeof transport !== 'function') {
    throw new TypeError('prefetchImages requires a transport function');
  }
  const results = [];
  for (const request of requests ?? []) {
    if (request.channel !== AUTHENTICATED_CHANNEL || !request.principalId) {
      results.push({ imageId: request?.imageId ?? null, ok: false, reason: 'anonymous_channel' });
      continue;
    }
    try {
      const delivered = await transport(request);
      results.push({ imageId: request.imageId, ok: true, ...(delivered ?? {}) });
    } catch (error) {
      results.push({
        imageId: request.imageId,
        ok: false,
        reason: 'fetch_failed',
        error: String(error?.message ?? error),
      });
    }
  }
  return results;
}

// 真实链路的 transport 工厂：用签名器为每张预取图签发当前用户的直链再 fetch。
// signUrl 由上层绑定 keyRing/刷新周期，保持本模块不持有密钥。
export function createSignedFetchTransport({ signUrl, fetchImpl = globalThis.fetch } = {}) {
  if (typeof signUrl !== 'function') throw new TypeError('signUrl must be a function');
  return async (request) => {
    if (request.channel !== AUTHENTICATED_CHANNEL) {
      throw new Error('prefetch must not use the public channel');
    }
    const url = signUrl(request);
    if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable in this runtime');
    const response = await fetchImpl(url);
    if (!response || !response.ok) {
      throw new Error(`thumbnail fetch failed: ${response?.status ?? 'no-response'}`);
    }
    return { url, status: response.status ?? 200 };
  };
}
