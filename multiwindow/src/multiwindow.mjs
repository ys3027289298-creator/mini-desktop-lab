
// 多窗口协调：窗口关系、广播、状态同步、关闭联动
export function createWindowManager() {
  const wins = new Map();
  return {
    create(id, { parent = null } = {}) {
      if (wins.has(id)) return { ok: false, reason: 'exists' };
      wins.set(id, { id, parent, children: [] });
      if (parent && wins.has(parent)) wins.get(parent).children.push(id);
      return { ok: true };
    },
    close(id) {
      const w = wins.get(id);
      if (!w) return { ok: false, reason: 'not_found' };
      // 关父窗口要连带关子窗口，否则会留下孤儿窗口
      const toClose = [id, ...w.children];
      for (const c of toClose) wins.delete(c);
      if (w.parent && wins.has(w.parent)) {
        const p = wins.get(w.parent);
        p.children = p.children.filter((x) => x !== id);
      }
      return { ok: true, closed: toClose };
    },
    // 广播：向所有窗口发消息，可以排除来源窗口
    broadcast(msg, { except } = {}) {
      const targets = [...wins.keys()].filter((id) => id !== except);
      return { sent: targets.length, to: targets };
    },
    list() { return [...wins.keys()]; },
    get(id) { return wins.get(id) ?? null; },
  };
}

// 状态同步：任一窗口改了共享状态，其他窗口要拿到，且带版本防旧值覆盖
export function mergeState(local, incoming) {
  if (!incoming || typeof incoming.version !== 'number') return { ok: false, reason: 'bad_payload' };
  if (incoming.version <= local.version) return { ok: false, reason: 'stale' };
  return { ok: true, state: { ...local, ...incoming } };
}
