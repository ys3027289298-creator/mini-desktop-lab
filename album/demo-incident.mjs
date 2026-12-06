
// 事故复现演示：用固定世界把投诉里的五个攻击面各打一次，再展示修复后的结果。
// 不依赖测试框架，直接 `node album/demo-incident.mjs` 可看完整链路。

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import { createIncidentWorld, viewAlbum, replayAlbumView } from './src/incident.mjs';
import { verifySignedThumbnailUrl } from './src/signed-url.mjs';
import { AccountImageCache } from './src/account-cache.mjs';
import { planPrefetch } from './src/prefetch.mjs';

const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'album-demo-'));
const world = createIncidentWorld({ cacheRoot });
const u = world.users;
const line = (s = '') => console.log(s);

line('案例：车友会活动合影相册 alb_club_2026（owner=u_club_lead，成员含 u_member_zhang）');
line('攻击者 u_stranger 在客户端把相册标识换成了别人的；设备上还切换过账号 u_alice。');
line('='.repeat(78));

// 1) 列表越权
line('\n[1] 列表接口：换相册标识');
const strangerView = viewAlbum(world, { userId: u.stranger });
line(`  u_stranger 请求 alb_club_2026 -> ok=${strangerView.ok} reason=${strangerView.reason} 可见图=${strangerView.visibleImageIds.length} 张`);
const memberView = viewAlbum(world, { userId: u.clubMember });
line(`  u_member_zhang 请求同一相册 -> ok=${memberView.ok} 可见集合=[${memberView.visibleImageIds.join(', ')}]`);

// 2) 缩略图裸链 vs 签名链
line('\n[2] 缩略图直链签名');
const bare = `${world.endpoint}/img_group_01`;
const bareCheck = verifySignedThumbnailUrl(bare, { keyRing: world.keyRing, principalId: u.clubMember });
line(`  旧裸链 ${bare}`);
line(`  验签结果 -> ${bareCheck.ok ? '通过（不该）' : bareCheck.reason}`);
const goodLink = memberView.links[0].url;
line(`  新签名链（签给 ${u.clubMember}，有效期为一个列表刷新周期 ${world.refreshPeriodMs / 60000} 分钟）:`);
line(`  ${goodLink}`);
const crossCheck = verifySignedThumbnailUrl(goodLink, { keyRing: world.keyRing, now: world.now, principalId: u.stranger });
line(`  同一条链换 u_stranger 的会话 -> ${crossCheck.ok ? '通过（不该）' : crossCheck.reason}`);
const expiredCheck = verifySignedThumbnailUrl(goodLink, { keyRing: world.keyRing, now: world.now + world.refreshPeriodMs + 1, principalId: u.clubMember, clockSkewMs: 0 });
line(`  超过一个刷新周期后 -> ${expiredCheck.reason}`);
const tampered = `${goodLink.slice(0, -1)}${goodLink.at(-1) === 'a' ? 'b' : 'a'}`;
const tamperCheck = verifySignedThumbnailUrl(tampered, { keyRing: world.keyRing, now: world.now, principalId: u.clubMember });
line(`  改一个签名字符 -> ${tamperCheck.reason}`);

// 3) 缓存按账号隔离
line('\n[3] 本地缓存账号隔离（真实临时目录）');
const cache = new AccountImageCache(cacheRoot);
const req = { path: '/remote/club/img_group_01.jpg', mtimeMs: world.now, size: 180 * 1024 };
const zhangFile = await cache.put(u.clubMember, req, Buffer.from('club-photo-bytes'));
line(`  ${u.clubMember} 写入 -> ${zhangFile.replace(cacheRoot, '<cacheRoot>')}`);
await cache.switchTo(u.alice);
const aliceHit = await cache.get(u.alice, req);
line(`  切换到 ${u.alice} 后读同一缩略图键 -> ${aliceHit === null ? 'null（隔离生效，看不到上一账号的图）' : '命中（泄漏！）'}`);
line(`  ${u.clubMember} 自己再读 -> ${(await cache.get(u.clubMember, req))?.toString()}`);
line(`  目录布局: <cacheRoot>/accounts/${u.clubMember}/thumb/... 与 accounts/${u.alice}/thumb/... 互不相交`);

// 4) 预取带身份且限相册
line('\n[4] 预取：身份 + 相册范围');
const album = world.albumById.get('alb_club_2026');
const anonPlan = planPrefetch({ album, currentIndex: 2, radius: 1, principal: null });
line(`  匿名上下文预取 -> ok=${anonPlan.ok} reason=${anonPlan.reason} 请求数=${anonPlan.requests.length}`);
const plan = planPrefetch({ album, currentIndex: 2, radius: 1, principal: { id: u.clubMember, authenticated: true } });
line(`  ${u.clubMember} 在第 3 张预取 radius=1 -> ${plan.requests.map((r) => `${r.imageId}(${r.channel},${r.principalId})`).join(', ')}`);
const evilAlbum = {
  id: 'alb_club_2026',
  images: [
    ...album.images.slice(0, 3),
    { id: 'img_other_album', order: 4, albumId: 'alb_other', name: '别人相册.jpg' },
    ...album.images.slice(3),
  ],
};
const scopePlan = planPrefetch({ album: evilAlbum, currentIndex: 3, radius: 1, principal: { id: u.clubMember, authenticated: true } });
line(`  合并列表里混入别的相册图片时，越界候选被剔除 -> skipped=${JSON.stringify(scopePlan.skipped)}`);

// 5) 分享可撤回，服务端即时失效
line('\n[5] 分享链接撤回');
const created = world.shares.createShare({ imageId: 'img_group_03', albumId: 'alb_club_2026', ownerId: u.clubMember, now: world.now });
const token = created.share.token;
line(`  ${u.clubMember} 生成分享 -> ${token}`);
line(`  撤回前解析 -> ${world.shares.accessShareImage(token).ok ? '可访问 img_group_03' : '被拒'}`);
const strangerRevoke = world.shares.revokeShare(token, { principal: { id: u.stranger }, now: world.now + 1000 });
line(`  u_stranger 尝试撤回 -> ${strangerRevoke.ok ? '成功（不该）' : strangerRevoke.reason}`);
const revoked = world.shares.revokeShare(token, { principal: { id: u.clubMember }, now: world.now + 2000 });
line(`  所有者撤回 -> ok=${revoked.ok} revokedAt=${revoked.share.revokedAt}`);
const after = world.shares.accessShareImage(token);
line(`  撤回后再解析 -> ok=${after.ok} reason=${after.reason}（服务端状态即时生效，与客户端缓存无关）`);

// 重放确定性
line('\n[6] 同一份相册重放两次');
const replay = replayAlbumView(world, { userId: u.clubMember });
line(`  可见集合一致=${replay.visibleSetsEqual}；签名链接逐字节一致=${replay.linksEqual}`);
line(`  可见集合: [${replay.first.visibleImageIds.join(', ')}]`);

await fs.rm(cacheRoot, { recursive: true, force: true });
line('\n演示结束。量化验收见 `node album/verify.mjs`，成本对照见 `node album/bench/cost-model.mjs`。');
