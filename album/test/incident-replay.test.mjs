
// 事故端到端重放：把投诉的五条链路在固定世界里全部打一遍，并核对题面收尾的两条验收线：
//   1) 列表校验 / 直链签名 / 缓存隔离 三者的度量误差都不超过两成；
//   2) 同一份相册重放两次，可见集合相同。
// 这个文件与 album/verify.mjs 共用 src/incident.mjs 的 collectMetrics，
// 所以 `node --test` 和验收脚本算的是同一套数。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createIncidentWorld,
  viewAlbum,
  replayAlbumView,
  collectMetrics,
  buildAuthzFleet,
  TOLERANCE,
  FIXED_NOW,
} from '../src/incident.mjs';
import { verifySignedThumbnailUrl } from '../src/signed-url.mjs';
import { planPrefetch } from '../src/prefetch.mjs';

async function tempCacheRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'album-incident-test-'));
}

test('事故链 1：换相册标识的 IDOR 在列表 ACL 处被拦，成员正常可见', () => {
  const world = createIncidentWorld();
  const attacker = viewAlbum(world, { userId: world.users.stranger });
  assert.equal(attacker.ok, false);
  assert.equal(attacker.reason, 'forbidden');
  assert.deepEqual(attacker.visibleImageIds, []);

  const member = viewAlbum(world, { userId: world.users.clubMember });
  assert.equal(member.ok, true);
  assert.deepEqual(member.visibleImageIds, [
    'img_group_01', 'img_group_02', 'img_group_03',
    'img_group_04', 'img_group_05', 'img_group_06',
  ]);

  // 业主、另一位成员、摄影师都能看；陌生人不行。
  for (const uid of [world.users.clubOwner, world.users.clubMember2, world.users.photographer]) {
    assert.equal(viewAlbum(world, { userId: uid }).ok, true, `${uid} 应在名单内`);
  }
});

test('事故链 2：缩略图裸链被拒，签名链防篡改/过期/跨账号共用', () => {
  const world = createIncidentWorld();
  const member = viewAlbum(world, { userId: world.users.clubMember });
  const first = member.links[0];

  // 旧的长期裸链（无签名参数）现在过不了校验。
  const bare = `${world.endpoint}/img_group_01`;
  assert.equal(verifySignedThumbnailUrl(bare, { keyRing: world.keyRing, principalId: world.users.clubMember }).reason, 'malformed');

  // 本人、当前时刻、当前会话：通过。
  assert.equal(first.verification, 'ok');
  const ok = verifySignedThumbnailUrl(first.url, { keyRing: world.keyRing, now: FIXED_NOW, principalId: world.users.clubMember });
  assert.equal(ok.ok, true);

  // 跨账号共用：签给张的链在陌生人会话里被拒。
  const shared = verifySignedThumbnailUrl(first.url, { keyRing: world.keyRing, now: FIXED_NOW, principalId: world.users.stranger });
  assert.equal(shared.reason, 'requester_mismatch');

  // 过期：有效期 = 一个刷新周期。
  const expired = verifySignedThumbnailUrl(first.url, {
    keyRing: world.keyRing, now: FIXED_NOW + world.refreshPeriodMs + 1,
    principalId: world.users.clubMember, clockSkewMs: 0,
  });
  assert.equal(expired.reason, 'expired');

  // 篡改。
  const tampered = `${first.url.slice(0, -1)}${first.url.at(-1) === 'a' ? 'b' : 'a'}`;
  assert.equal(verifySignedThumbnailUrl(tampered, { keyRing: world.keyRing, now: FIXED_NOW, principalId: world.users.clubMember }).reason, 'bad_signature');
});

test('事故链 3：切换账号后缓存目录隔离，新账号读不到旧账号的图（真实落盘）', async () => {
  const root = await tempCacheRoot();
  try {
    const world = createIncidentWorld({ cacheRoot: root });
    const cache = world.cache;
    const thumbRequest = { path: '/remote/club/img_group_01.jpg', mtimeMs: FIXED_NOW, size: 160 * 1024 };

    await cache.put(world.users.clubMember, thumbRequest, Buffer.from('club-photo-01'));
    await cache.put(world.users.clubMember2, { ...thumbRequest, path: '/remote/club/img_group_02.jpg' }, Buffer.from('club-photo-02'));

    // 切换到设备上的新账号 u_alice。
    await cache.switchTo(world.users.alice);
    assert.equal(await cache.get(world.users.alice, thumbRequest), null);
    assert.equal(await cache.has(world.users.alice, thumbRequest), false);
    assert.deepEqual(await cache.list(world.users.alice), []);

    // 旧账号文件仍在各自目录，且本人可读。
    assert.equal((await cache.get(world.users.clubMember, thumbRequest)).toString(), 'club-photo-01');
    assert.equal((await cache.list(world.users.clubMember)).length, 1);

    // 物理目录边界。
    const rootResolved = path.resolve(root);
    const zhangPath = cache.fileFor(world.users.clubMember, thumbRequest);
    const alicePath = cache.fileFor(world.users.alice, thumbRequest);
    assert.ok(path.resolve(zhangPath).startsWith(rootResolved + path.sep));
    assert.notEqual(path.dirname(zhangPath), path.dirname(alicePath));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('事故链 4：预取带身份、走认证通道、范围不越出当前相册', () => {
  const world = createIncidentWorld();
  const album = world.albumById.get('alb_club_2026');

  // 匿名预取直接无计划。
  assert.equal(planPrefetch({ album, currentIndex: 2, principal: null }).reason, 'unauthenticated');

  const plan = planPrefetch({ album, currentIndex: 2, radius: 1, principal: { id: world.users.clubMember } });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.requests.map((r) => r.imageId), ['img_group_02', 'img_group_03', 'img_group_04']);
  for (const req of plan.requests) {
    assert.equal(req.channel, 'authenticated-album');
    assert.equal(req.principalId, world.users.clubMember);
    assert.equal(req.albumId, 'alb_club_2026');
  }
});

test('事故链 5：分享可撤回，撤回后服务端立即判失效，与客户端缓存无关', () => {
  const world = createIncidentWorld();
  const created = world.shares.createShare({
    imageId: 'img_group_03', albumId: 'alb_club_2026', ownerId: world.users.clubMember, now: FIXED_NOW,
  });
  const token = created.share.token;
  assert.equal(world.shares.accessShareImage(token).ok, true);

  // 陌生人撤不了。
  assert.equal(world.shares.revokeShare(token, { principal: { id: world.users.stranger }, now: FIXED_NOW + 1 }).reason, 'forbidden');
  // 所有者撤回，下一次解析立即 revoked。
  assert.equal(world.shares.revokeShare(token, { principal: { id: world.users.clubMember }, now: FIXED_NOW + 2 }).ok, true);
  assert.equal(world.shares.resolveShare(token).reason, 'revoked');
  assert.equal(world.shares.accessShareImage(token).reason, 'revoked');
});

test('收尾验收：三个控制的误差都不超过两成，全部度量 PASS', async () => {
  const root = await tempCacheRoot();
  try {
    const metrics = await collectMetrics({ cacheRoot: root });

    assert.equal(metrics.tolerance, 0.2);
    // 列表校验：对 59 条舰队请求与 oracle 逐条一致，IDOR 全拦。
    assert.equal(metrics.authz.mismatches, 0);
    assert.ok(metrics.authz.errorRate <= TOLERANCE);
    assert.equal(metrics.authz.idorBlocked, metrics.authz.idorAttempts);
    assert.ok(metrics.authz.pass);

    // 直链签名：TTL 误差网格为 0；相位/跨用户/篡改全对。
    assert.equal(metrics.signed.ttlMaxRelativeError, 0);
    assert.ok(metrics.signed.ttlMaxRelativeError <= TOLERANCE);
    assert.equal(metrics.signed.phaseMismatches, 0);
    assert.equal(metrics.signed.crossUserBlocked, metrics.signed.crossUserLinks);
    assert.equal(metrics.signed.tamperBlocked, metrics.signed.tamperChecks);
    assert.ok(metrics.signed.pass);

    // 缓存隔离：跨账号泄漏 0；隔离命中对合法 oracle 误差 0；真实落盘隔离成立。
    assert.equal(metrics.cache.isolatedCrossAccountHits, 0);
    assert.equal(metrics.cache.isolatedHitErrorRelative, 0);
    assert.ok(metrics.cache.isolatedHitErrorRelative <= TOLERANCE);
    assert.equal(metrics.cache.fsIsolation.isolated, true);
    assert.ok(metrics.cache.pass);

    // 重放确定性。
    assert.equal(metrics.replay.visibleSetsEqual, true);
    assert.equal(metrics.replay.linksDeterministic, true);
    assert.ok(metrics.replay.pass);

    assert.equal(metrics.allPass, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('收尾验收：同一份相册用相同输入重放两次，可见集合与签名链完全相同', () => {
  const world = createIncidentWorld();
  const args = { userId: world.users.clubMember, albumId: 'alb_club_2026', at: FIXED_NOW };
  const replay = replayAlbumView(world, args);
  assert.equal(replay.visibleSetsEqual, true);
  assert.equal(replay.linksEqual, true);
  assert.deepEqual(replay.first.visibleImageIds, replay.second.visibleImageIds);
  assert.deepEqual(replay.first.links.map((l) => l.url), replay.second.links.map((l) => l.url));
});

test('鉴权舰队本身确定：两次构建请求序列一致', () => {
  const a = buildAuthzFleet();
  const b = buildAuthzFleet();
  assert.deepEqual(a.requests, b.requests);
  assert.equal(a.requests.length, 59);
});
