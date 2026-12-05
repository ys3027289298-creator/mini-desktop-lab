
// 本地备份：差量、保留策略、校验、恢复点
export function plan(files, lastBackupAt) {
  const changed = files.filter((f) => (f.mtime ?? 0) > (lastBackupAt ?? 0));
  const bytes = changed.reduce((a, f) => a + (f.size ?? 0), 0);
  return { count: changed.length, bytes, files: changed.map((f) => f.path) };
}

// 保留策略：按代保留，最近的留多份、远的留少份
export function retention(list, { keepRecent = 3, keepDaily = 7, keepWeekly = 4 } = {}) {
  const sorted = [...list].sort((a, b) => b.at - a.at);
  const keep = new Set();
  sorted.slice(0, keepRecent).forEach((x) => keep.add(x.id));
  // 每天一份
  const byDay = new Map();
  for (const x of sorted) {
    const d = new Date(x.at).toISOString().slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, x.id);
  }
  [...byDay.values()].slice(0, keepDaily).forEach((id) => keep.add(id));
  // 每周一份
  const byWeek = new Map();
  for (const x of sorted) {
    const t = new Date(x.at);
    const onejan = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    const w = Math.floor(((t - onejan) / 86400000 + onejan.getUTCDay()) / 7);
    const k = `${t.getUTCFullYear()}-${w}`;
    if (!byWeek.has(k)) byWeek.set(k, x.id);
  }
  [...byWeek.values()].slice(0, keepWeekly).forEach((id) => keep.add(id));
  return { keep: sorted.filter((x) => keep.has(x.id)).map((x) => x.id), drop: sorted.filter((x) => !keep.has(x.id)).map((x) => x.id) };
}

// 校验：备份文件的摘要要和记录一致，不一致说明写入没完成
export function verify(expected, actual) {
  if (!expected || !actual) return { ok: false, reason: 'missing' };
  if (expected.length !== actual.length) return { ok: false, reason: 'mismatch' };
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return diff === 0 ? { ok: true } : { ok: false, reason: 'mismatch' };
}

// 恢复点：只能恢复到「校验通过且完整」的那一份
export function latestRestorable(backups) {
  const ok = backups.filter((b) => b.complete && b.verified).sort((a, b) => b.at - a.at);
  return ok[0] ?? null;
}
