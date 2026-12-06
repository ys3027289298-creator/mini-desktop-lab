
// 事故重放与验收度量。
//
// 把题面里的五条链路在同一个确定性世界里跑一遍：列表 ACL、签名直链、账号隔离缓存、
// 带上下文的相册内预取、可撤回分享。collectMetrics() 对三个要盯住的控制
// （列表校验 / 直链签名 / 缓存隔离）分别给出“实测 vs  oracle”的误差，
// 阈值都是题面的两成（0.2）；安全属性（越权放行、跨账号命中、撤回后放行）要求 0。
// 同一份相册用相同输入重放两次，可见集合必须完全一致。
//
// 这个文件既被 test/incident-replay.test.mjs 引用，也被 album/verify.mjs 与
// album/demo-incident.mjs 引用，保证测试、自检脚本、演示算的是同一套东西。

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import {
  listAlbumImages,
  authorizeAlbum,
  canAccessAlbum,
  findAlbum,
} from './access.mjs';
import {
  createKeyRing,
  mintThumbnailUrl,
  mintAlbumThumbnailUrls,
  verifySignedThumbnailUrl,
  ttlForRefreshPeriod,
  DEFAULT_REFRESH_PERIOD_MS,
} from './signed-url.mjs';
import { AccountImageCache } from './account-cache.mjs';
import { planPrefetch } from './prefetch.mjs';
import { createShareStore } from './share.mjs';
import { cacheTradeoffReport } from './cache-sim.mjs';

export const TOLERANCE = 0.2; // 题面：三者的误差都不超过两成
export const FIXED_NOW = 1_796_000_000_000; // 固定时钟，重放确定性

// 事故世界：车友会合影相册 + 另一个家庭相册，外加一个设备上的两个账号。
export function createIncidentWorld({ now = FIXED_NOW, cacheRoot = null } = {}) {
  const clubImages = Array.from({ length: 6 }, (_, i) => ({
    id: `img_group_${String(i + 1).padStart(2, '0')}`,
    order: i + 1,
    albumId: 'alb_club_2026',
    name: `车友会合影_${i + 1}.jpg`,
    bytes: 3_800_000 + i * 137_000,
  }));
  const albums = [
    {
      id: 'alb_club_2026',
      title: '车友会 2026 秋季活动合影',
      ownerId: 'u_club_lead',
      members: ['u_photographer', 'u_member_zhang', 'u_member_li'],
      images: clubImages,
    },
    {
      id: 'alb_family',
      title: '家庭相册',
      ownerId: 'u_alice',
      members: [],
      images: [
        { id: 'img_family_01', order: 1, albumId: 'alb_family', name: '生日.jpg', bytes: 2_100_000 },
        { id: 'img_family_02', order: 2, albumId: 'alb_family', name: '野餐.jpg', bytes: 2_400_000 },
      ],
    },
  ];

  let shareCounter = 0;
  const keyRing = createKeyRing(
    { k2026: 'incident-demo-hmac-secret-0001', k2025: 'incident-demo-hmac-secret-old' },
    { current: 'k2026' },
  );
  const shares = createShareStore({
    randomToken: () => `share_token_fixed_${String(++shareCounter).padStart(3, '0')}`,
  });

  return {
    now,
    albums,
    albumById: new Map(albums.map((album) => [album.id, album])),
    keyRing,
    shares,
    refreshPeriodMs: DEFAULT_REFRESH_PERIOD_MS,
    endpoint: 'https://cdn.mini-desktop.test/thumb',
    cache: cacheRoot ? new AccountImageCache(cacheRoot) : null,
    users: {
      clubOwner: 'u_club_lead',
      clubMember: 'u_member_zhang',
      clubMember2: 'u_member_li',
      photographer: 'u_photographer',
      stranger: 'u_stranger', // 投诉事件里换相册标识的人
      alice: 'u_alice', // 同一台设备上切换到的新账号
    },
  };
}

// 安全查看链的一次完整执行：列表 ACL -> 批量签名直链 -> 带身份的相册内预取计划。
export function viewAlbum(world, { userId, albumId = 'alb_club_2026', at = world.now, radius = 1 } = {}) {
  const principal = { id: userId, authenticated: true };
  const listed = listAlbumImages({ albumId, principal }, world.albums);
  if (!listed.ok) {
    return {
      ok: false,
      reason: listed.reason,
      albumId,
      userId,
      at,
      visibleImageIds: [],
      links: [],
      prefetch: null,
    };
  }

  // 先由已授权的相册批量签发（每张链都签给当前请求者、TTL 一个刷新周期），
  // 再用同一套校验器带着当前会话身份回验，保证链在交付给查看器前就是可用的。
  const minted = mintAlbumThumbnailUrls({
    album: { images: listed.images },
    principal: { id: userId },
    endpoint: world.endpoint,
    keyRing: world.keyRing,
    now: at,
    refreshPeriodMs: world.refreshPeriodMs,
  });
  const links = minted.map(({ imageId, url }) => {
    const check = verifySignedThumbnailUrl(url, {
      keyRing: world.keyRing,
      now: at,
      principalId: userId,
    });
    return { imageId, url, verification: check.ok ? 'ok' : check.reason };
  });

  const album = findAlbum(world.albums, albumId);
  const prefetch = planPrefetch({ album, currentIndex: 0, radius, principal });

  return {
    ok: true,
    reason: null,
    albumId,
    userId,
    at,
    visibleImageIds: listed.visibleImageIds,
    images: listed.images,
    links,
    prefetch,
  };
}

// 重放两次并比对可见集合（以及固定时钟下的链接/计划，保证整条链确定性）。
export function replayAlbumView(world, args) {
  const first = viewAlbum(world, args);
  const second = viewAlbum(world, args);
  const setEqual = JSON.stringify(first.visibleImageIds) === JSON.stringify(second.visibleImageIds);
  const linksEqual = JSON.stringify(first.links.map((l) => l.url)) === JSON.stringify(second.links.map((l) => l.url));
  return { first, second, visibleSetsEqual: setEqual, linksEqual };
}

// ---- 确定性鉴权舰队：若干相册 + 用户 + 请求，oracle 就是资源上的名单判定 ----
export function buildAuthzFleet() {
  const albums = [
    { id: 'a_public_club', ownerId: 'u_owner_1', members: ['u_m1', 'u_m2', 'u_m3'] },
    { id: 'a_private_family', ownerId: 'u_owner_2', members: ['u_m4'] },
    { id: 'a_empty_members', ownerId: 'u_owner_3', members: [] },
    { id: 'a_big', ownerId: 'u_owner_4', members: Array.from({ length: 40 }, (_, i) => `u_big_${i}`) },
  ];
  const users = ['u_owner_1', 'u_owner_2', 'u_owner_3', 'u_owner_4', 'u_m1', 'u_m2', 'u_m3', 'u_m4', 'u_big_0', 'u_big_39', 'u_stranger_1', 'u_stranger_2', 'u_anon'];
  const requests = [];
  let seq = 0;
  for (const album of albums) {
    for (const user of users) {
      requests.push({
        seq: seq += 1,
        albumId: album.id,
        userId: user,
        kind: canAccessAlbum(album, user) ? 'legit' : 'cross',
      });
    }
  }
  // 额外的 IDOR 换标识尝试：攻击者直接拿别人的相册 id。
  const idorTargets = [
    ['u_stranger_1', 'a_public_club'],
    ['u_stranger_2', 'a_private_family'],
    ['u_stranger_1', 'a_empty_members'],
    ['u_anon', 'a_big'],
    ['u_m1', 'a_private_family'], // 是 A 相册成员但不是 B 相册成员
    ['u_m4', 'a_public_club'],
  ];
  for (const [userId, albumId] of idorTargets) {
    requests.push({ seq: (seq += 1), albumId, userId, kind: 'idor' });
  }
  // 不存在的相册标识（旧实现在这里就“通过存在性校验”之外的另一支）。
  requests.push({ seq: (seq += 1), albumId: 'a_does_not_exist', userId: 'u_m1', kind: 'missing' });
  return { albums, requests };
}

function rate(numerator, denominator) {
  return denominator === 0 ? 0 : numerator / denominator;
}

// 三个控制的误差度量 + 重放一致性。verify.mjs 与测试共用。
export async function collectMetrics({ cacheRoot = null } = {}) {
  // 1) 列表校验：实现判定 vs 名单 oracle，全量请求逐条比对。
  const fleet = buildAuthzFleet();
  let authzMismatches = 0;
  let idorTotal = 0;
  let idorBlocked = 0;
  let missingHandled = 0;
  for (const request of fleet.requests) {
    const decision = authorizeAlbum(
      { albumId: request.albumId, principal: { id: request.userId, authenticated: request.userId !== 'u_anon' } },
      fleet.albums,
    );
    const album = findAlbum(fleet.albums, request.albumId);
    const oracleAllowed = Boolean(album) && canAccessAlbum(album, request.userId);
    if (decision.ok !== oracleAllowed) authzMismatches += 1;
    if (request.kind === 'idor') {
      idorTotal += 1;
      if (!decision.ok) idorBlocked += 1;
    }
    if (request.kind === 'missing' && !decision.ok && decision.reason === 'missing_album') {
      missingHandled += 1;
    }
  }
  const authzErrorRate = rate(authzMismatches, fleet.requests.length);
  const authz = {
    requests: fleet.requests.length,
    mismatches: authzMismatches,
    errorRate: authzErrorRate,
    idorAttempts: idorTotal,
    idorBlocked,
    idorBlockRate: rate(idorBlocked, idorTotal),
    missingHandled,
    tolerance: TOLERANCE,
    pass: authzErrorRate <= TOLERANCE && idorBlocked === idorTotal && missingHandled === 1,
  };

  // 2) 直链签名：TTL 对刷新周期的误差网格 + 时钟相位网格 + 跨请求者共用。
  const ring = createKeyRing({ k: 'metrics-secret' }, { current: 'k' });
  const periods = [30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000];
  const phases = [0, 0.25, 0.5, 0.75, 0.9, 0.99, 1];
  const at0 = FIXED_NOW;
  let ttlMaxRelativeError = 0;
  let phaseTotal = 0;
  let phaseMismatches = 0;
  let crossUserTotal = 0;
  let crossUserBlocked = 0;
  let tamperBlocked = 0;
  let tamperTotal = 0;
  const ttlByPeriod = {};

  for (const refreshPeriodMs of periods) {
    const ttl = ttlForRefreshPeriod(refreshPeriodMs);
    ttlByPeriod[refreshPeriodMs] = ttl;
    ttlMaxRelativeError = Math.max(ttlMaxRelativeError, Math.abs(ttl - refreshPeriodMs) / refreshPeriodMs);

    const url = mintThumbnailUrl({
      endpoint: 'https://cdn.metrics.test/thumb',
      imageId: 'img_grid_01',
      requesterId: 'u_a',
      keyRing: ring,
      now: at0,
      refreshPeriodMs,
    });

    for (const phase of phases) {
      const at = at0 + Math.round(refreshPeriodMs * phase);
      const result = verifySignedThumbnailUrl(url, { keyRing: ring, now: at, principalId: 'u_a', clockSkewMs: 0 });
      phaseTotal += 1;
      // 相位 1.0 恰好在过期边界：at-exp=0，不算过期，应通过。
      const expectedValid = phase <= 1;
      if (result.ok !== expectedValid) phaseMismatches += 1;
    }
    // 越过有效期 1ms 必须拒。
    const late = verifySignedThumbnailUrl(url, {
      keyRing: ring, now: at0 + ttl + 1, principalId: 'u_a', clockSkewMs: 0,
    });
    if (late.ok || late.reason !== 'expired') phaseMismatches += 1;
    phaseTotal += 1;

    // 签给 u_a 的链拿到 u_b 的会话上下文里用，必须拒（链接不能共用）。
    crossUserTotal += 1;
    const shared = verifySignedThumbnailUrl(url, { keyRing: ring, now: at0, principalId: 'u_b', clockSkewMs: 0 });
    if (!shared.ok && shared.reason === 'requester_mismatch') crossUserBlocked += 1;

    // 篡改签名末位（保持长度）必须拒。
    const lastChar = url[url.length - 1];
    const flipped = lastChar === 'a' ? 'b' : 'a';
    const tampered = `${url.slice(0, -1)}${flipped}`;
    tamperTotal += 1;
    const tamperResult = verifySignedThumbnailUrl(tampered, { keyRing: ring, now: at0, principalId: 'u_a', clockSkewMs: 0 });
    if (!tamperResult.ok && tamperResult.reason === 'bad_signature') tamperBlocked += 1;
  }
  const signed = {
    periods,
    ttlByPeriod,
    ttlMaxRelativeError,
    phaseChecks: phaseTotal,
    phaseMismatches,
    phaseErrorRate: rate(phaseMismatches, phaseTotal),
    crossUserLinks: crossUserTotal,
    crossUserBlocked,
    crossUserBlockRate: rate(crossUserBlocked, crossUserTotal),
    tamperChecks: tamperTotal,
    tamperBlocked,
    tolerance: TOLERANCE,
    pass: ttlMaxRelativeError <= TOLERANCE
      && phaseMismatches === 0
      && crossUserBlocked === crossUserTotal
      && tamperBlocked === tamperTotal,
  };

  // 3) 缓存隔离：确定性 workload 对照 + 可选真实落盘隔离检查。
  const tradeoff = cacheTradeoffReport();
  let fsIsolation = null;
  if (cacheRoot) {
    const cache = new AccountImageCache(cacheRoot);
    const request = { path: '/remote/club/img_01.jpg', mtimeMs: 1796000000000, size: 180 * 1024 };
    await cache.put('u_member_zhang', request, Buffer.from('thumbnail-bytes-zhang'));
    const zhangRead = await cache.get('u_member_zhang', request);
    const aliceRead = await cache.get('u_alice', request);
    const aliceHas = await cache.has('u_alice', request);
    const zhangFiles = await cache.list('u_member_zhang');
    const aliceFiles = await cache.list('u_alice');
    fsIsolation = {
      zhangReadsOwn: Boolean(zhangRead && zhangRead.toString() === 'thumbnail-bytes-zhang'),
      aliceReadIsNull: aliceRead === null,
      aliceHasFalse: aliceHas === false,
      zhangFileCount: zhangFiles.length,
      aliceFileCount: aliceFiles.length,
      isolated: Boolean(zhangRead && zhangRead.toString() === 'thumbnail-bytes-zhang') && aliceRead === null && aliceHas === false && aliceFiles.length === 0,
    };
  }
  const cache = {
    events: tradeoff.events,
    accounts: tradeoff.accounts,
    oracleLegitHits: tradeoff.oracleLegitHits,
    isolatedHitErrorRelative: tradeoff.isolatedHitErrorRelative,
    sharedHitRate: tradeoff.shared.hitRate,
    isolatedHitRate: tradeoff.isolated.hitRate,
    sharedCrossAccountHits: tradeoff.shared.crossAccountHits,
    isolatedCrossAccountHits: tradeoff.isolated.crossAccountHits,
    sharedLegitHits: tradeoff.shared.ownHits,
    isolatedHits: tradeoff.isolated.hits,
    legitHitLossRelative: tradeoff.legitHitLossRelative,
    fsIsolation,
    tolerance: TOLERANCE,
    pass: tradeoff.withinTolerance
      && tradeoff.isolated.crossAccountHits === 0
      && tradeoff.isolatedHitErrorRelative <= TOLERANCE
      && (fsIsolation ? fsIsolation.isolated : true),
  };

  // 重放一致性：同一相册同一参数跑两遍。
  const world = createIncidentWorld({ cacheRoot: null });
  const replay = replayAlbumView(world, { userId: world.users.clubMember });
  const replayConsistency = {
    visibleSetsEqual: replay.visibleSetsEqual,
    linksDeterministic: replay.linksEqual,
    visibleImageIds: replay.first.visibleImageIds,
    pass: replay.visibleSetsEqual && replay.linksEqual,
  };

  return {
    tolerance: TOLERANCE,
    authz,
    signed,
    cache,
    replay: replayConsistency,
    allPass: authz.pass && signed.pass && cache.pass && replayConsistency.pass,
  };
}

// 供 verify.mjs 造临时缓存目录。
export async function makeTempCacheRoot(prefix = 'album-cache-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}
