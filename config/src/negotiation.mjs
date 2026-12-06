// 配置版本协商与多版本留存
//
// 背景：配置变更线与客户端发版线相互独立——
//   - 配置先改、老客户端不认识新字段 → 直接崩（靠协商：不给老客户端下发更高 schema）；
//   - 客户端先发、配置还没跟上 → 新功能不可用（返回服务端能理解的最新版，功能按开关降级）。
// 服务端保留多个配置版本，保留个数由在用客户端版本分布决定：覆盖 ≥90% 用户即可，
// 剩下的队列强制升级。

// 语义化版本比较：返回 -1 / 0 / 1；无法解析的版本按 0 段处理但不抛错。
export function compareSemver(a, b) {
  const parse = (v) => {
    if (typeof v !== 'string') return [0, 0, 0];
    const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
    if (!m) return [0, 0, 0];
    return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

// 版本排序键：seq（发布序号）优先，其次 publishedAt，最后 configVersion 字典序。
// 全部由输入给出，函数本身不碰时钟，保证重放一致。
function rank(v) {
  return [
    Number.isInteger(v?.seq) ? v.seq : 0,
    typeof v?.publishedAt === 'number' ? v.publishedAt : 0,
  ];
}

export function byNewest(a, b) {
  const ra = rank(a);
  const rb = rank(b);
  if (rb[0] !== ra[0]) return rb[0] - ra[0];
  if (rb[1] !== ra[1]) return rb[1] - ra[1];
  return String(b.configVersion ?? '').localeCompare(String(a.configVersion ?? ''));
}

// 单个配置版本是否能被这个客户端理解/运行：
// 1) 配置 schema 版本不得高于客户端支持的最高版本（防新字段崩老客户端）；
// 2) 若配置声明了 minClientVersion，则客户端 App 版本必须达标。
export function isCompatible(version, request = {}) {
  if (!version || version.withdrawn) return false;
  if (!Number.isInteger(version.schemaVersion)) return false;
  if (version.schemaVersion > (request.supportedSchema ?? 0)) return false;
  if (version.minClientVersion && request.clientVersion) {
    if (compareSemver(request.clientVersion, version.minClientVersion) < 0) return false;
  }
  // 作用域过滤：请求与版本都带 env/appId 且不一致时不匹配。
  if (request.env && version.env && request.env !== version.env) return false;
  if (request.appId && version.appId && request.appId !== version.appId) return false;
  return true;
}

// 协商：在服务端保留的版本里选客户端能理解的最新一版。
export function negotiate(request = {}, versions = []) {
  const list = [...versions].sort(byNewest);
  const compatible = list.filter((v) => isCompatible(v, request));
  const newestOverall = list[0] ?? null;
  const maxServerSchema = list.reduce((m, v) => (Number.isInteger(v.schemaVersion) ? Math.max(m, v.schemaVersion) : m), 0);

  if (compatible.length === 0) {
    // 没有任何可下发版本：客户端必须强制升级到能理解的版本。
    const target = newestOverall?.minClientVersion ?? newestOverall?.requiredClientVersion ?? null;
    return {
      ok: false,
      decision: 'force_upgrade',
      forceUpgrade: true,
      reason: 'no_compatible_config_version',
      latestConfigVersion: newestOverall?.configVersion ?? null,
      latestSchemaVersion: newestOverall?.schemaVersion ?? null,
      upgradeClientVersion: target,
      warnings: [],
    };
  }

  const selected = compatible[0];
  const downgraded = newestOverall !== null && selected.configVersion !== newestOverall.configVersion;
  const clientAhead = (request.supportedSchema ?? 0) > maxServerSchema;

  const warnings = [];
  if (downgraded) {
    warnings.push(
      `serving config ${selected.configVersion} (schema ${selected.schemaVersion}) ` +
        `instead of newest ${newestOverall.configVersion} (schema ${newestOverall.schemaVersion}): client supports ${request.supportedSchema ?? 0}`,
    );
  }
  if (clientAhead) {
    warnings.push(
      `client schema ${request.supportedSchema} is newer than all server configs (max ${maxServerSchema}); ` +
        'new-feature flags absent, features degrade gracefully instead of crashing',
    );
  }

  return {
    ok: true,
    decision: 'serve',
    forceUpgrade: false,
    selected,
    configVersion: selected.configVersion,
    schemaVersion: selected.schemaVersion,
    downgraded,
    clientAhead,
    serverLatestSchema: maxServerSchema,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 留存规划：保留多少个配置版本，由在用客户端版本分布决定
// ---------------------------------------------------------------------------

// distribution 队列项：{ clientVersion, supportedSchema, users }
// versions：服务端历史配置版本（同 negotiate 的形状）。
// targetCoverage：目标覆盖比例，默认 0.9——覆盖九成用户即可，其余强制升级。
//
// 算法（纯函数、确定性）：
//   1. 每个客户端队列用 negotiate 求出它实际会拿到的配置版本（它所需的最旧边界）；
//   2. 按新旧顺序考虑「只保留最新 K 个版本」，计算被覆盖用户数；
//   3. 取满足 coverage >= target 的最小 K；K 之外的旧版本可清理；
//   4. 未覆盖队列列入 forceUpgrade。
export function planRetention(distribution = [], versions = [], { targetCoverage = 0.9 } = {}) {
  const sortedVersions = [...versions].sort(byNewest);
  const totalUsers = distribution.reduce((sum, c) => sum + (Number(c.users) || 0), 0);

  const cohorts = distribution.map((c) => {
    const neg = negotiate(
      { supportedSchema: c.supportedSchema ?? 0, clientVersion: c.clientVersion ?? null },
      sortedVersions,
    );
    return {
      clientVersion: c.clientVersion ?? null,
      supportedSchema: c.supportedSchema ?? 0,
      users: Number(c.users) || 0,
      servesConfigVersion: neg.ok ? neg.configVersion : null,
      forceUpgrade: !neg.ok,
      reason: neg.ok ? null : neg.reason,
    };
  });

  if (sortedVersions.length === 0) {
    return {
      targetCoverage,
      keepCount: 0,
      keep: [],
      prune: [],
      coverage: 0,
      coveredUsers: 0,
      totalUsers,
      uncovered: cohorts,
      uncoveredFraction: totalUsers === 0 ? 0 : 1,
      policy: 'no_versions_all_clients_force_upgrade',
    };
  }

  let chosenK = sortedVersions.length;
  let coverage = 0;
  let coveredUsers = 0;

  for (let k = 1; k <= sortedVersions.length; k += 1) {
    const keptIds = new Set(sortedVersions.slice(0, k).map((v) => v.configVersion));
    coveredUsers = cohorts
      .filter((c) => c.servesConfigVersion && keptIds.has(c.servesConfigVersion))
      .reduce((sum, c) => sum + c.users, 0);
    coverage = totalUsers === 0 ? 1 : coveredUsers / totalUsers;
    if (coverage + 1e-12 >= targetCoverage) {
      chosenK = k;
      break;
    }
  }

  const keep = sortedVersions.slice(0, chosenK);
  const prune = sortedVersions.slice(chosenK);
  const keptIds = new Set(keep.map((v) => v.configVersion));
  const uncovered = cohorts.filter((c) => !(c.servesConfigVersion && keptIds.has(c.servesConfigVersion)));
  const uncoveredUsers = uncovered.reduce((sum, c) => sum + c.users, 0);
  const uncoveredFraction = totalUsers === 0 ? 0 : uncoveredUsers / totalUsers;

  return {
    targetCoverage,
    keepCount: keep.length,
    keep,
    prune,
    coverage: totalUsers === 0 ? 1 : coveredUsers / totalUsers,
    coveredUsers,
    totalUsers,
    uncovered,
    uncoveredUsers,
    uncoveredFraction,
    policy: uncovered.length === 0 ? 'all_covered' : 'target_coverage_met_rest_force_upgrade',
  };
}

// 分布驱动的留存个数与回滚窗口要求的保留个数取大值：
// 留存既要覆盖九成在线客户端，也要保证回滚窗口内的历史版本还在。
export function effectiveKeepCount(distributionPlan, { rollbackKeepCount = 0 } = {}) {
  return Math.max(distributionPlan?.keepCount ?? 0, rollbackKeepCount);
}
