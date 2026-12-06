
// 两条取图路线的安全边界与带宽成本模型。
//
// 题面要求：签名直链 与 全部走代理 各算一次“安全边界”和“带宽成本”，按这两个指标挑一条。
// 这里把账算成可复算的纯函数：所有假设集中在 ASSUMPTIONS，脚本输出的数字与
// album/README.md 对照表、test/cost-model.test.mjs 用的是同一份计算。
// 运行：node album/bench/cost-model.mjs            打印对照表
//       node album/bench/cost-model.mjs --write    额外写 cost-results.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ASSUMPTIONS = Object.freeze({
  // 规模：一个上线后的车友会/社区图片查看器量级（可按实际改）。
  activeUsersPerMonth: 20_000,
  albumsPerUser: 4,
  imagesPerAlbum: 60,
  // 每张缩略图每月被列表/查看器请求的次数（滚动列表 + 翻看）。
  thumbViewsPerImageMonth: 30,
  // 每张原图每月在查看器里放大查看的次数。
  fullViewsPerImageMonth: 6,
  thumbBytes: 160 * 1024, // 缩略图平均 160 KiB（约 400px JPEG）
  fullBytes: 3.5 * 1024 * 1024, // 原图平均 3.5 MiB
  // 列表刷新周期（与 signed-url.DEFAULT_REFRESH_PERIOD_MS 对齐：5 分钟）。
  refreshIntervalMs: 5 * 60 * 1000,
  // 每个活跃用户每天查看器在线约 2 小时，期间每 5 分钟随列表刷新一次。
  listRefreshesPerActiveUserDay: 2 * 60 / 5, // = 24
  // 带宽单价（美元 / GiB，公开云出口/CDN 典型量级，仅用于量级对照）。
  appEgressPricePerGiB: 0.08, // 自有应用服务器公网出口
  cdnEgressPricePerGiB: 0.02, // CDN/对象存储分发
  controlPlaneJsonBytesPerList: 12_000, // 一次相册列表 JSON（含图片元数据，不含图）
});

const GIB = 1024 ** 3;
const TIB = 1024 ** 4;

function gib(bytes) {
  return bytes / GIB;
}
function tib(bytes) {
  return bytes / TIB;
}
function usd(gibValue, pricePerGib) {
  return gibValue * pricePerGib;
}
function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// 只算图片字节流量与请求量；控制面 JSON 单独列，避免和图片流量混在一起。
export function trafficModel(a = ASSUMPTIONS) {
  const imageCount = a.activeUsersPerMonth * a.albumsPerUser * a.imagesPerAlbum;
  const thumbRequests = imageCount * a.thumbViewsPerImageMonth;
  const fullRequests = imageCount * a.fullViewsPerImageMonth;
  const thumbBytes = thumbRequests * a.thumbBytes;
  const fullBytes = fullRequests * a.fullBytes;
  const imageBytes = thumbBytes + fullBytes;

  // 列表刷新产生的控制面流量（按活跃用户每天刷新次数估月：30 天）。
  const listRequestsMonth = a.activeUsersPerMonth * a.listRefreshesPerActiveUserDay * 30;
  const controlBytes = listRequestsMonth * a.controlPlaneJsonBytesPerList;

  return {
    imageCount,
    thumbRequests,
    fullRequests,
    imageRequests: thumbRequests + fullRequests,
    thumbBytes,
    fullBytes,
    imageBytes,
    imageGiB: gib(imageBytes),
    imageTiB: tib(imageBytes),
    thumbGiB: gib(thumbBytes),
    fullGiB: gib(fullBytes),
    thumbTiB: tib(thumbBytes),
    fullTiB: tib(fullBytes),
    listRequestsMonth,
    controlBytes,
    controlGiB: gib(controlBytes),
    // 平均 QPS（按月 30 天），用于容量/连接数直觉。
    averageImageQps: (thumbRequests + fullRequests) / (30 * 24 * 3600),
  };
}

// 两条路线的安全边界评估。enforcementPoints 数的是“必须正确执行访问控制的组件”。
export function securityBoundary() {
  return {
    signedDirect: {
      name: '签名直链（对象存储/CDN + HMAC）',
      bytePath: '客户端 -> CDN/对象存储（图片字节不经过应用服务器）',
      enforcementPoints: [
        '列表接口在相册资源上做 ACL（请求者 ∈ 可访问名单），只给有权的人签发',
        '签名服务持有 HMAC 密钥，签名覆盖图片/请求者/iat/exp/kid',
        'CDN/对象存储边缘验签 + 校验过期（可选再校验请求者会话绑定）',
      ],
      enforcementPointCount: 3,
      keyManagement: '需要密钥环与轮换（kid）、时钟同步；密钥泄露=可批量签链，靠轮换止损',
      revocation: '单条缩略图链在 TTL（=列表刷新周期，默认 5 分钟）内自然失效；密钥轮换可立即作废旧 kid；分享链接的撤回是独立的服务端状态',
      residualRisk: '有效期内的链本身是能力凭证，转发即可能被用；靠短 TTL + 请求者绑定 + 不长期公开 URL 控制',
      authzBypassSurface: '只有列表/签发面需要做资源鉴权，图片数据面不新增鉴权代码路径',
    },
    proxy: {
      name: '全部走代理（应用服务器逐张转发）',
      bytePath: '客户端 -> 应用代理 -> 对象存储（每个图片字节都经过自有服务器）',
      enforcementPoints: [
        '代理端点对每个图片请求校验会话与相册/图片权限（每次请求都过同一条鉴权链）',
        '代理到存储用服务端凭据，存储不直接暴露',
      ],
      enforcementPointCount: 2,
      keyManagement: '不需要把签名密钥分发到边缘；存储凭据只在服务端',
      revocation: '服务端状态即时生效（分享撤回、账号封禁、权限变更下一次请求就拦住）',
      residualRisk: '鉴权集中、语义最简单；但代理本身成为带宽/连接/内存瓶颈和 DoS 目标，流式转发还要处理背压',
      authzBypassSurface: '数据面每个请求都必须鉴权，一个漏判就是全量图片外泄；且鉴权结果难以在共享 CDN 缓存',
    },
  };
}

export function costComparison(a = ASSUMPTIONS) {
  const t = trafficModel(a);
  const boundary = securityBoundary();

  // 路线 A：签名直链。自有应用服务器只扛控制面 JSON；图片字节走 CDN/存储。
  const signedOwnImageGiB = 0;
  const signedCdnImageGiB = t.imageGiB;
  const signedOwnEgressCost = usd(signedOwnImageGiB, a.appEgressPricePerGiB);
  const signedCdnCost = usd(signedCdnImageGiB, a.cdnEgressPricePerGiB);
  const signedControlCost = usd(t.controlGiB, a.appEgressPricePerGiB);

  // 路线 B：全部代理。图片字节全部从自有应用服务器出口。
  const proxyOwnImageGiB = t.imageGiB;
  const proxyEgressCost = usd(proxyOwnImageGiB, a.appEgressPricePerGiB);
  const proxyControlCost = signedControlCost;

  return {
    assumptions: a,
    traffic: t,
    boundary,
    roads: {
      signedDirect: {
        id: 'signed-direct',
        ...boundary.signedDirect,
        ownImageEgressGiB: round(signedOwnImageGiB, 2),
        cdnImageEgressGiB: round(signedCdnImageGiB, 2),
        ownEgressCostUsdMonth: round(signedOwnEgressCost + signedControlCost, 2),
        cdnDeliveryCostUsdMonth: round(signedCdnCost, 2),
        totalBandwidthCostUsdMonth: round(signedOwnEgressCost + signedControlCost + signedCdnCost, 2),
        ownAppImageTrafficShare: 0,
      },
      proxy: {
        id: 'proxy',
        ...boundary.proxy,
        ownImageEgressGiB: round(proxyOwnImageGiB, 2),
        cdnImageEgressGiB: 0,
        ownEgressCostUsdMonth: round(proxyEgressCost + proxyControlCost, 2),
        cdnDeliveryCostUsdMonth: 0,
        totalBandwidthCostUsdMonth: round(proxyEgressCost + proxyControlCost, 2),
        ownAppImageTrafficShare: 1,
      },
    },
    // 决策按题面两个指标：安全边界（控制点数 + 残余风险）与带宽成本（自有出口）。
    decision: {
      chosen: 'signed-direct',
      reason: [
        '带宽：代理路线让约 ' + round(t.imageTiB, 1) + ' TiB/月图片流量压在自有应用出口上，',
        '签名直链把图片字节全部卸到 CDN/对象存储，自有应用图片出口为 0；',
        '安全边界：两条路都能把鉴权做对（本模块的 ACL + 签名校验 + 撤回状态不依赖路线），',
        '签名直链的额外代价是密钥环管理，已由 kid 轮换覆盖；其残余风险（TTL 内链可转发）',
        '被“有效期=列表刷新周期（' + a.refreshIntervalMs / 60000 + ' 分钟）+ 请求者绑定”压到一个刷新周期内。',
        '代理路线保留为敏感相册/无密钥管理条件时的兜底通道。',
      ].join(''),
    },
  };
}

export function formatReport(report = costComparison()) {
  const t = report.traffic;
  const lines = [];
  lines.push('相册取图路线：安全边界 × 带宽成本模型');
  lines.push('='.repeat(72));
  lines.push(`规模假设：${report.assumptions.activeUsersPerMonth} 活跃用户/月，`
    + `${report.assumptions.albumsPerUser} 相册/人，${report.assumptions.imagesPerAlbum} 图/相册`);
  lines.push(`图片总量 ${t.imageCount.toLocaleString()} 张；月请求 ${t.imageRequests.toLocaleString()} 次`
    + `（平均 ${round(t.averageImageQps, 1)} QPS）`);
  lines.push(`月图片流量：缩略图 ${round(t.thumbTiB, 2)} TiB + 原图 ${round(t.fullTiB, 2)} TiB`
    + ` = ${round(t.imageTiB, 2)} TiB（${round(t.imageGiB).toLocaleString()} GiB）`);
  lines.push(`控制面列表 JSON：${round(t.controlGiB, 3)} GiB/月`);
  lines.push('-'.repeat(72));
  for (const road of [report.roads.signedDirect, report.roads.proxy]) {
    lines.push(`【${road.name}】`);
    lines.push(`  字节路径：${road.bytePath}`);
    lines.push(`  安全执行点：${road.enforcementPointCount} 个`
      + `（${road.enforcementPoints.map((p, i) => `${i + 1}.${p}`).join('；')}）`);
    lines.push(`  自有应用图片出口：${road.ownImageEgressGiB.toLocaleString()} GiB/月`);
    if (road.cdnImageEgressGiB) lines.push(`  CDN/存储分发：${road.cdnImageEgressGiB.toLocaleString()} GiB/月`);
    lines.push(`  自有出口带宽成本：$${road.ownEgressCostUsdMonth.toLocaleString()}/月`
      + `；CDN 分发成本：$${road.cdnDeliveryCostUsdMonth.toLocaleString()}/月`
      + `；带宽相关合计：$${road.totalBandwidthCostUsdMonth.toLocaleString()}/月`);
    lines.push(`  密钥/凭据：${road.keyManagement}`);
    lines.push(`  撤回/失效：${road.revocation}`);
    lines.push(`  残余风险：${road.residualRisk}`);
    lines.push('-'.repeat(72));
  }
  lines.push(`决策：采用 ${report.decision.chosen}。${report.decision.reason}`);
  return lines.join('\n');
}

// 直接运行时打印；--write 落盘 JSON。被测试 import 时不执行。
function main() {
  const report = costComparison();
  console.log(formatReport(report));
  if (process.argv.includes('--write')) {
    const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cost-results.json');
    fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`\n已写入 ${out}`);
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
