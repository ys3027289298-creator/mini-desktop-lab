
// 云同步：冲突判定、合并、重试、离线队列
export function conflict(local, remote, base) {
  const localChanged = local.rev !== base.rev;
  const remoteChanged = remote.rev !== base.rev;
  if (localChanged && remoteChanged && local.hash !== remote.hash) return { conflict: true, reason: 'both_changed' };
  if (localChanged) return { conflict: false, winner: 'local' };
  if (remoteChanged) return { conflict: false, winner: 'remote' };
  return { conflict: false, winner: 'none' };
}

// 合并：字段级合并，冲突字段按「本地优先」或「远端优先」定
export function merge(local, remote, { prefer = 'local' } = {}) {
  const out = { ...remote };
  for (const [k, v] of Object.entries(local)) {
    if (!(k in remote)) { out[k] = v; continue; }
    if (remote[k] === v) continue;
    out[k] = prefer === 'local' ? v : remote[k];
  }
  return out;
}

// 重试：指数退避加抖动，避免多端同时重试造成尖峰
export function backoff(attempt, { baseMs = 500, maxMs = 30000, jitter = 0.2, rand = Math.random } = {}) {
  const raw = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const d = raw * (1 - jitter + jitter * 2 * rand());
  return Math.round(Math.min(maxMs, d));
}

// 离线队列：离线期间的操作要缓存，恢复后按顺序重放；重复的要合并
export function createQueue() {
  const items = [];
  return {
    push(op) {
      const i = items.findIndex((x) => x.key === op.key && op.coalesce);
      if (i >= 0) { items[i] = op; return { replaced: true, size: items.length }; }
      items.push(op);
      return { replaced: false, size: items.length };
    },
    drain() { const d = [...items]; items.length = 0; return d; },
    get size() { return items.length; },
  };
}
