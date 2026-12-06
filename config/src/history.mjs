// 配置历史与一键回滚
//
// 回滚只能回滚客户端时，配置已经改了——所以配置侧必须保留历史版本并支持一键切回。
// 历史保留期由「回滚问题的最晚发现时间」（检测滞后）定出：
// 最晚 D 天发现问题，就至少保留 D 天内发布过的版本，到期前不允许清理。
// 历史采用 append-only：回滚不是删除/覆盖，而是生成一条 restoredFrom 指向旧版的
// 新条目，审计链完整，任何时候都能再切回。

export const DAY_MS = 24 * 60 * 60 * 1000;

const cloneJson = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// 最晚发现时间（天）决定保留期：取观测到的检测滞后最大值；没有数据时给 0
// （由调用方的运维策略补默认窗口，例如 30 天）。
export function retentionDaysFromDiscovery(delaysDays = []) {
  const valid = (Array.isArray(delaysDays) ? delaysDays : [])
    .map((d) => Number(d))
    .filter((d) => Number.isFinite(d) && d >= 0);
  if (valid.length === 0) return 0;
  return Math.max(...valid);
}

// 某条历史在给定「最晚发现窗口」下是否仍应保留。
export function isWithinRetention(entry, { now, maxDiscoveryDays }) {
  if (!entry || typeof entry.publishedAt !== 'number') return false;
  const cutoff = now - maxDiscoveryDays * DAY_MS;
  return entry.publishedAt >= cutoff;
}

// 历史仓库。clock 可注入（测试用固定时钟）；生产用默认 Date.now。
export function createConfigHistory({ now = () => Date.now() } = {}) {
  /** @type {Array<object>} */
  const entries = [];
  let seq = 0;

  function append({ version, record, by = 'ops', note = '', kind = 'publish', restoredFrom = null, rolledBackFrom = null, publishedAt }) {
    if (version === undefined || version === null || String(version).trim() === '') {
      throw new Error('config history entry requires a version');
    }
    if (entries.some((e) => e.version === version)) {
      throw new Error(`duplicate config history version: ${version}`);
    }
    const entry = {
      id: `cfg-hist-${++seq}`,
      version: String(version),
      record: cloneJson(record),
      by,
      note,
      kind, // 'publish' | 'rollback'
      restoredFrom, // 回滚条目：被恢复的旧版本号
      rolledBackFrom, // 回滚发生时的当前版本号
      publishedAt: typeof publishedAt === 'number' ? publishedAt : now(),
    };
    entries.push(entry);
    return cloneJson(entry);
  }

  return {
    // 发布一个新配置版本（发布前应已通过 validateConfigRecord / 协商校验）。
    publish({ version, record, by, note, publishedAt } = {}) {
      return append({ version, record, by, note, kind: 'publish', publishedAt });
    },

    list() {
      return entries.map((e) => cloneJson(e));
    },

    get(version) {
      const e = entries.find((x) => x.version === String(version));
      return e ? cloneJson(e) : null;
    },

    // 当前生效版本 = 最新一条（发布或回滚都会在尾部追加）。
    current() {
      return entries.length ? cloneJson(entries[entries.length - 1]) : null;
    },

    // 一键切回指定历史版本：复制旧记录生成一条 rollback 条目。
    rollbackTo(version, { by = 'ops', reason = '', at } = {}) {
      const target = entries.find((e) => e.version === String(version));
      if (!target) return { ok: false, reason: 'version_not_found', version: String(version) };
      const active = entries[entries.length - 1] ?? null;
      const rollbackVersion = `rollback-${target.version}-${entries.length + 1}`;
      const event = append({
        version: rollbackVersion,
        record: target.record,
        by,
        note: reason ? `一键回滚到 ${target.version}：${reason}` : `一键回滚到 ${target.version}`,
        kind: 'rollback',
        restoredFrom: target.version,
        rolledBackFrom: active?.version ?? null,
        publishedAt: at,
      });
      return {
        ok: true,
        event,
        activeVersion: event.version,
        restoredVersion: target.version,
        // 回滚后生效的配置内容就是目标历史版本的内容。
        activeRecord: cloneJson(target.record),
      };
    },

    // 按保留期清理：早于 (now - maxDiscoveryDays) 的非保护条目删除。
    // 保护：当前生效条目、最近 keepLast 条（给连续回滚留余量）。
    prune({ at = now(), maxDiscoveryDays = 30, keepLast = 1 } = {}) {
      const cutoff = at - maxDiscoveryDays * DAY_MS;
      const currentVersion = entries.length ? entries[entries.length - 1].version : null;
      const protectedIds = new Set(entries.slice(-Math.max(0, keepLast)).map((e) => e.id));

      const removed = [];
      const remaining = [];
      for (const e of entries) {
        const expired = e.publishedAt < cutoff;
        const protected_ = e.version === currentVersion || protectedIds.has(e.id);
        if (expired && !protected_) removed.push(cloneJson(e));
        else remaining.push(e);
      }
      entries.length = 0;
      entries.push(...remaining);

      return {
        cutoff,
        maxDiscoveryDays,
        pruned: removed.map((e) => e.version),
        prunedEntries: removed,
        retained: entries.map((e) => e.version),
      };
    },
  };
}

// 回滚规划：给定历史与出问题的版本，推荐最近的可用回滚目标
// （优先问题版本之前的最后一条 publish；rollback 条目不作为回滚目标链）。
export function planRollbackTarget(history, badVersion) {
  const list = typeof history?.list === 'function' ? history.list() : Array.isArray(history) ? history : [];
  const publishes = list.filter((e) => e.kind === 'publish');
  const badIndex = publishes.findIndex((e) => e.version === String(badVersion));
  if (badIndex >= 0) {
    // 问题版本在发布链上：回滚到它之前的最近一次发布；它已是最早版本则无目标。
    return badIndex > 0 ? publishes[badIndex - 1].version : null;
  }
  // 问题版本不在发布链（未知版本或回滚条目）：推荐倒数第二次发布作为兜底目标。
  return publishes.length >= 2 ? publishes[publishes.length - 2].version : null;
}
