
// 相册安全链验收脚本：跑 collectMetrics()，打印三个控制的误差与重放一致性。
// 退出码 0 = 全部满足题面阈值（三者误差 ≤ 两成、重放可见集合一致）。
// 用法：node album/verify.mjs

import { collectMetrics, makeTempCacheRoot } from './src/incident.mjs';

const cacheRoot = await makeTempCacheRoot('album-verify-');
try {
  const m = await collectMetrics({ cacheRoot });

  const pct = (x) => `${(x * 100).toFixed(2)}%`;
  const row = (name, block) => {
    console.log(`\n● ${name}`);
    console.log(`  判定: ${block.pass ? 'PASS' : 'FAIL'}（阈值误差 ≤ ${(m.tolerance * 100).toFixed(0)}%）`);
  };

  console.log('相册安全链验收：列表校验 / 直链签名 / 缓存隔离 + 重放确定性');
  console.log('='.repeat(72));

  row('1. 列表校验（请求者 ∈ 资源可访问名单）', m.authz);
  console.log(`  请求数 ${m.authz.requests}，与名单 oracle 不一致 ${m.authz.mismatches}，误差 ${pct(m.authz.errorRate)}`);
  console.log(`  IDOR 换标识尝试 ${m.authz.idorAttempts}，拦截 ${m.authz.idorBlocked}（拦截率 ${pct(m.authz.idorBlockRate)}）`);
  console.log(`  不存在相册标识正确返回 missing_album：${m.authz.missingHandled}/1`);

  row('2. 直链签名（HMAC + 过期时间 + 请求者 + kid 轮换）', m.signed);
  console.log(`  刷新周期网格 ${m.signed.periods.length} 档（30s~30min），TTL 对周期最大相对误差 ${pct(m.signed.ttlMaxRelativeError)}`);
  console.log(`  时钟相位/越界校验 ${m.signed.phaseChecks} 项，不一致 ${m.signed.phaseMismatches}，误差 ${pct(m.signed.phaseErrorRate)}`);
  console.log(`  跨请求者共用链接 ${m.signed.crossUserLinks} 条，拒绝 ${m.signed.crossUserBlocked}（${pct(m.signed.crossUserBlockRate)}）`);
  console.log(`  签名篡改 ${m.signed.tamperChecks} 条，拒绝 ${m.signed.tamperBlocked}`);

  row('3. 缓存隔离（按账号目录）', m.cache);
  console.log(`  确定性 workload ${m.cache.events} 事件 / ${m.cache.accounts} 账号；合法命中 oracle=${m.cache.oracleLegitHits}`);
  console.log(`  共用缓存命中率 ${pct(m.cache.sharedHitRate)}，其中跨账号泄漏命中 ${m.cache.sharedCrossAccountHits}（即事故本身）`);
  console.log(`  隔离缓存命中率 ${pct(m.cache.isolatedHitRate)}，命中 ${m.cache.isolatedHits}，跨账号命中 ${m.cache.isolatedCrossAccountHits}`);
  console.log(`  隔离命中对合法 oracle 的误差 ${pct(m.cache.isolatedHitErrorRelative)}；相对共用缓存自有命中的损失 ${pct(m.cache.legitHitLossRelative)}`);
  if (m.cache.fsIsolation) {
    const f = m.cache.fsIsolation;
    console.log(`  真实落盘隔离：本人读到=${f.zhangReadsOwn}，他人读为 null=${f.aliceReadIsNull}，`
      + `他人 has=false=${f.aliceHasFalse}，目录文件数 张=${f.zhangFileCount} 艾丽丝=${f.aliceFileCount}`);
  }

  row('4. 重放确定性（同一相册两次）', m.replay);
  console.log(`  可见集合一致=${m.replay.visibleSetsEqual}，签名链接逐字节一致=${m.replay.linksDeterministic}`);
  console.log(`  可见图片：${m.replay.visibleImageIds.join(', ')}`);

  console.log('\n' + '='.repeat(72));
  console.log(m.allPass ? 'ALL CHECKS PASS' : 'CHECKS FAILED');
  process.exitCode = m.allPass ? 0 : 1;
} catch (error) {
  console.error('验收脚本运行失败：', error);
  process.exitCode = 1;
}
