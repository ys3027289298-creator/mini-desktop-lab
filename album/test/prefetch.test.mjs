
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preload } from '../../gallery/src/gallery.mjs';
import { orderedImages } from '../src/access.mjs';
import {
  PUBLIC_IMAGE_CHANNEL,
  AUTHENTICATED_CHANNEL,
  principalIdOf,
  planPrefetch,
  prefetchImages,
  createSignedFetchTransport,
} from '../src/prefetch.mjs';

const album = {
  id: 'alb_club',
  images: Array.from({ length: 7 }, (_, i) => ({ id: `img_${i + 1}`, order: i + 1, albumId: 'alb_club' })),
};
const principal = { id: 'u_zhang', authenticated: true };

test('principalIdOf 识别会话身份，拒绝匿名', () => {
  assert.equal(principalIdOf(principal), 'u_zhang');
  assert.equal(principalIdOf({ userId: 'u_li' }), 'u_li');
  assert.equal(principalIdOf(null), null);
  assert.equal(principalIdOf({ id: 'u_x', authenticated: false }), null);
  assert.equal(principalIdOf({}), null);
});

test('预取窗口复用 gallery.preload：当前+左右各一，半径可配', () => {
  assert.deepEqual(preload(3, 7, { radius: 1 }), [2, 3, 4]);
  const plan = planPrefetch({ album, currentIndex: 3, radius: 1, principal });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.requests.map((r) => r.index), [2, 3, 4]);
  assert.deepEqual(plan.requests.map((r) => r.imageId), ['img_3', 'img_4', 'img_5']);
});

test('radius=0 只取当前张；边界处自动夹取不越界', () => {
  const center = planPrefetch({ album, currentIndex: 3, radius: 0, principal });
  assert.deepEqual(center.requests.map((r) => r.imageId), ['img_4']);
  const first = planPrefetch({ album, currentIndex: 0, radius: 1, principal });
  assert.deepEqual(first.requests.map((r) => r.imageId), ['img_1', 'img_2']);
  const last = planPrefetch({ album, currentIndex: 6, radius: 1, principal });
  assert.deepEqual(last.requests.map((r) => r.imageId), ['img_6', 'img_7']);
});

test('可用 currentImageId 定位当前张', () => {
  const plan = planPrefetch({ album, currentImageId: 'img_5', radius: 1, principal });
  assert.deepEqual(plan.requests.map((r) => r.imageId), ['img_4', 'img_5', 'img_6']);
});

test('匿名上下文不出预取计划——预取不能走匿名通道', () => {
  for (const p of [null, undefined, {}, { id: 'u_x', authenticated: false }]) {
    const plan = planPrefetch({ album, currentIndex: 3, radius: 1, principal: p });
    assert.equal(plan.ok, false);
    assert.equal(plan.reason, 'unauthenticated');
    assert.deepEqual(plan.requests, []);
  }
});

test('当前位置非法时返回 bad_current_position', () => {
  assert.equal(planPrefetch({ album, currentIndex: 99, principal }).reason, 'bad_current_position');
  assert.equal(planPrefetch({ album, currentImageId: 'nope', principal }).reason, 'bad_current_position');
  assert.equal(planPrefetch({ currentIndex: 0, principal }).reason, 'missing_album');
});

test('每个预取请求都带认证通道与请求者身份，且锁死当前相册', () => {
  const plan = planPrefetch({ album, currentIndex: 3, radius: 2, principal });
  assert.ok(plan.requests.length > 0);
  for (const req of plan.requests) {
    assert.equal(req.channel, AUTHENTICATED_CHANNEL);
    assert.notEqual(req.channel, PUBLIC_IMAGE_CHANNEL);
    assert.equal(req.principalId, 'u_zhang');
    assert.equal(req.albumId, 'alb_club');
  }
});

test('合并列表里混入别的相册图片时，越界候选被剔除并记录 skipped', () => {
  const mixed = {
    id: 'alb_club',
    images: [
      ...album.images.slice(0, 3),
      { id: 'img_intruder', order: 4, albumId: 'alb_other' },
      ...album.images.slice(3),
    ],
  };
  // 计划按 order/id 排序后的位置取窗口，所以先算出混入图在规范顺序里的下标。
  const ordered = orderedImages(mixed);
  const intruderIndex = ordered.findIndex((image) => image.id === 'img_intruder');
  assert.ok(intruderIndex >= 0);

  // radius=0：窗口只含混入图本身，它必须进 skipped 而不是 requests。
  const solo = planPrefetch({ album: mixed, currentIndex: intruderIndex, radius: 0, principal });
  assert.deepEqual(solo.skipped, [{ index: intruderIndex, imageId: 'img_intruder', reason: 'out_of_album' }]);
  assert.deepEqual(solo.requests, []);

  // radius=1：相邻的本相册图照常预取，混入图仍被剔除。
  const plan = planPrefetch({ album: mixed, currentIndex: intruderIndex, radius: 1, principal });
  assert.deepEqual(plan.skipped, [{ index: intruderIndex, imageId: 'img_intruder', reason: 'out_of_album' }]);
  assert.ok(!plan.requests.some((r) => r.imageId === 'img_intruder'));
  assert.ok(plan.requests.every((r) => r.albumId === 'alb_club'));
});

test('prefetchImages 只通过注入的认证 transport 发请求，结果逐张回传', async () => {
  const plan = planPrefetch({ album, currentIndex: 3, radius: 1, principal });
  const calls = [];
  const results = await prefetchImages(plan.requests, async (req) => {
    calls.push(req);
    return { status: 200 };
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.imageId), ['img_3', 'img_4', 'img_5']);
  assert.ok(calls.every((c) => c.channel === AUTHENTICATED_CHANNEL && c.principalId === 'u_zhang'));
  assert.equal(results.every((r) => r.ok), true);
  assert.deepEqual(results.map((r) => r.imageId), ['img_3', 'img_4', 'img_5']);
});

test('缺身份/错通道的请求不会被 transport 发出', async () => {
  let called = 0;
  const results = await prefetchImages(
    [
      { imageId: 'x1', channel: PUBLIC_IMAGE_CHANNEL },
      { imageId: 'x2', channel: AUTHENTICATED_CHANNEL }, // 缺 principalId
      { imageId: 'x3', channel: AUTHENTICATED_CHANNEL, principalId: 'u_zhang' },
    ],
    async () => { called += 1; return { ok: true }; },
  );
  assert.equal(called, 1);
  assert.equal(results[0].reason, 'anonymous_channel');
  assert.equal(results[1].reason, 'anonymous_channel');
  assert.equal(results[2].ok, true);
});

test('transport 抛错被收成 fetch_failed，不影响其余预取', async () => {
  const results = await prefetchImages(
    [
      { imageId: 'a', channel: AUTHENTICATED_CHANNEL, principalId: 'u_zhang' },
      { imageId: 'b', channel: AUTHENTICATED_CHANNEL, principalId: 'u_zhang' },
    ],
    async (req) => { if (req.imageId === 'a') throw new Error('network down'); return {}; },
  );
  assert.equal(results[0].ok, false);
  assert.equal(results[0].reason, 'fetch_failed');
  assert.equal(results[1].ok, true);
});

test('createSignedFetchTransport 用签名器生成带身份的 URL 再 fetch', async () => {
  const seen = [];
  const transport = createSignedFetchTransport({
    signUrl: (req) => `https://cdn.test/${req.imageId}?u=${req.principalId}&s=sig`,
    fetchImpl: async (url) => { seen.push(url); return { ok: true, status: 200 }; },
  });
  const req = { imageId: 'img_4', channel: AUTHENTICATED_CHANNEL, principalId: 'u_zhang' };
  const out = await transport(req);
  assert.equal(out.status, 200);
  assert.equal(seen[0], 'https://cdn.test/img_4?u=u_zhang&s=sig');

  await assert.rejects(transport({ imageId: 'x', channel: PUBLIC_IMAGE_CHANNEL }), /public channel/);
  assert.throws(() => createSignedFetchTransport({}), /signUrl/);
});
