
// 缓存隔离的确定性仿真：量化“隔离更安全但命中率低”这笔取舍。
//
// 模型刻意把旧实现抽象成“所有账号共用一个缓存命名空间、键里没有账号维度”，
// 新实现是“每个账号一个命名空间”。workload 是固定种子的确定性序列，
// 同一份 workload 重放多少次结果都一样，供 incident-replay 与 bench 核对。
//
// 指标：
//   - crossAccountHits：共用缓存里，后一个账号命中前一个账号留下的键——这就是泄漏；
//   - ownHitsShared：共用缓存中命中且缓存属主就是当前请求者的次数（合法命中）；
//   - hitsIsolated：隔离缓存的命中（全部是合法命中）；
//   - legitHitLossRelative：隔离相对共用缓存“合法命中”的相对损失，
//     无容量上限时应为 0——共用缓存里多出的命中恰好都是跨账号泄漏，不是收益。

// 固定 LCG（Numerical Recipes 常数），不用 Math.random，保证可重放。
function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// 构造“同一台设备上依次切换多个账号”的访问序列：每个账号先顺序翻完自己相册，
// 再按偏置随机回看（翻回前面的图），这正是查看器里会产生缓存复用的行为。
// 缓存键用相册内局部 id（img_01…），对应旧缓存键里没有账号维度的情形。
export function buildCacheWorkload({
  accounts = 6,
  imagesPerAccount = 12,
  viewsPerAccount = 240,
  seed = 20261207,
} = {}) {
  const random = lcg(seed);
  const events = [];
  for (let a = 0; a < accounts; a += 1) {
    const userId = `u_${1000 + a}`;
    for (let v = 0; v < viewsPerAccount; v += 1) {
      let index;
      if (v < imagesPerAccount) {
        index = v; // 首轮顺序浏览
      } else {
        const roll = random();
        index = roll < 0.7
          ? Math.floor(random() * imagesPerAccount)
          : Math.floor(random() * Math.min(4, imagesPerAccount));
      }
      events.push({
        seq: events.length,
        userId,
        accountIndex: a,
        cacheKey: `img_${String(index + 1).padStart(2, '0')}`,
        imageRef: `${userId}/alb_${a + 1}/img_${String(index + 1).padStart(2, '0')}`,
      });
    }
  }
  return events;
}

function lruEvict(store, capacity) {
  if (capacity === Infinity || Number.isNaN(capacity)) return;
  while (store.size > capacity) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
}

// mode: 'shared'（旧：单命名空间）| 'isolated'（新：按账号命名空间）
export function simulateCache(events, { mode = 'isolated', capacity = Infinity } = {}) {
  if (mode !== 'shared' && mode !== 'isolated') {
    throw new RangeError(`unknown cache mode ${mode}`);
  }
  const sharedStore = mode === 'shared' ? new Map() : null;
  const perUserStores = new Map();

  let hits = 0;
  let ownHits = 0;
  let crossAccountHits = 0;
  const leaked = [];

  events.forEach((event) => {
    let store;
    if (mode === 'shared') {
      store = sharedStore;
    } else {
      if (!perUserStores.has(event.userId)) perUserStores.set(event.userId, new Map());
      store = perUserStores.get(event.userId);
    }

    const existing = store.get(event.cacheKey);
    if (existing) {
      hits += 1;
      if (mode === 'shared' && existing.owner !== event.userId) {
        crossAccountHits += 1;
        leaked.push({
          seq: event.seq,
          cachedBy: existing.owner,
          accessedBy: event.userId,
          cacheKey: event.cacheKey,
          imageRef: event.imageRef,
        });
      } else {
        ownHits += 1;
      }
      // 命中也刷新 LRU 顺序：删掉再写回。
      store.delete(event.cacheKey);
      store.set(event.cacheKey, existing);
    } else {
      store.set(event.cacheKey, { owner: event.userId, imageRef: event.imageRef });
      lruEvict(store, capacity);
    }
  });

  const total = events.length;
  return {
    mode,
    capacity,
    total,
    hits,
    misses: total - hits,
    hitRate: total === 0 ? 0 : hits / total,
    ownHits,
    ownHitRate: total === 0 ? 0 : ownHits / total,
    crossAccountHits,
    crossAccountLeakRate: total === 0 ? 0 : crossAccountHits / total,
    leaked,
    namespaces: mode === 'shared' ? 1 : perUserStores.size,
  };
}

// 一次跑出对照结论，供 verify 脚本 / 测试 / README 引用。
export function cacheTradeoffReport(options = {}) {
  const events = buildCacheWorkload(options.workload ?? {});
  const shared = simulateCache(events, { mode: 'shared', capacity: options.capacity ?? Infinity });
  const isolated = simulateCache(events, { mode: 'isolated', capacity: options.capacity ?? Infinity });

  // 合法命中 oracle：同一账号此前已经请求过同一个键，这次在隔离缓存里“理应”命中。
  // 这是衡量隔离缓存误差的基准：隔离实现的命中数对它的相对偏差就是题面那条两成线。
  const seenByUser = new Set();
  let oracleLegitHits = 0;
  for (const event of events) {
    const signature = `${event.userId}\u0000${event.cacheKey}`;
    if (seenByUser.has(signature)) oracleLegitHits += 1;
    seenByUser.add(signature);
  }
  const isolatedHitErrorRelative = oracleLegitHits === 0
    ? 0
    : Math.abs(isolated.hits - oracleLegitHits) / oracleLegitHits;

  // 共用缓存里“合法”的自有命中（不含跨账号泄漏）；隔离相对它没有损失（无容量上限时）。
  const legitLoss = shared.ownHits === 0
    ? 0
    : Math.max(0, shared.ownHits - isolated.hits) / shared.ownHits;

  return {
    events: events.length,
    accounts: new Set(events.map((e) => e.userId)).size,
    oracleLegitHits,
    isolatedHitErrorRelative,
    shared,
    isolated,
    legitHitLossRelative: legitLoss,
    // 验收线：隔离缓存相对合法命中 oracle 的误差 ≤ 两成；跨账号泄漏必须为 0
    //（安全属性不允许“误差”）。
    withinTolerance: isolatedHitErrorRelative <= 0.2 && isolated.crossAccountHits === 0,
  };
}
