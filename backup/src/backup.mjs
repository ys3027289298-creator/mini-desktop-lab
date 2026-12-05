
// 本地备份：差量、保留策略、校验、恢复点
//
// 备份目录持续膨胀，根因有三处，本模块逐条约束：
// 1) 变化按「内容摘要」判定，不看修改时间。打开再保存、同步工具扫描都会刷新 mtime
//    却不改内容，按时间就会把同一份内容反复打包。规则写成：变化 ⇔ 摘要不同。
// 2) 保留按时间分层（近期留密、远期留疏），层数由「需要回溯多久」定，不按文件数——
//    大文件和小文件单次备份成本差一个量级，按份数留没有意义。
// 3) 索引放在备份范围之外。索引记录每个文件在哪个包，若它本身在备份范围内，就会被
//    打进包里；下一轮索引变大、包又变大，形成自我放大的循环。

import { createHash } from 'node:crypto';
import { posix as path } from 'node:path';

// —— 三个显式结论 ——
// 摘要算法的大小阈值：文件大小与计算耗时的权衡。小文件用强摘要（全量、抗碰撞，
// 反正读起来便宜），大文件用快摘要（抽样、不扫全文，省耗时）。
export const STRONG_LIMIT = 1 << 20; // 1 MiB 及以内走强摘要
export const TIER_COUNT = 3;        // 保留三层：最近 / 每天 / 每周
const DAY = 86400000;

// 大文件用快摘要：只取长度加头、中、尾抽样做 FNV-1a，不读整个文件。
function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
function fastDigest(content) {
  const s = String(content);
  const n = s.length;
  const step = Math.max(1, n >> 4);
  let sample = '';
  for (let i = 0; i < n; i += step) sample += s[i];
  return `fast-${n.toString(16)}-${fnv1a(Buffer.from(sample))}`;
}

// 按大小选摘要算法：小 → strong，大 → fast。
export function chooseAlgorithm(size, { strongLimit = STRONG_LIMIT } = {}) {
  return (size ?? 0) <= strongLimit ? 'strong' : 'fast';
}

// 算一份文件的摘要。允许调用方在 file.digest 里预算好；否则按大小选算法现场算。
// 注意：mtime 不参与。
export function digest(file, opts) {
  if (file.digest) return file.digest;
  const algo = chooseAlgorithm(file.size, opts);
  const content = file.content ?? '';
  if (algo === 'strong') return `sha256-${createHash('sha256').update(content).digest('hex')}`;
  return fastDigest(content);
}

// 差量：变化当且仅当摘要不同。known 是上一轮索引里的 path → 摘要。
// 没有旧记录（首次）或摘要不一致才算变化；mtime 刷新但摘要相同的文件被跳过。
export function plan(files, known = new Map(), opts) {
  const knownDigests = known instanceof Map ? known : new Map(Object.entries(known));
  const changed = [];
  for (const f of files) {
    const d = digest(f, opts);
    if (knownDigests.get(f.path) !== d) {
      changed.push({ path: f.path, digest: d, size: f.size ?? 0 });
    }
  }
  const bytes = changed.reduce((a, f) => a + f.size, 0);
  return {
    count: changed.length,
    bytes,
    files: changed.map((f) => f.path),
    digests: new Map(changed.map((f) => [f.path, f.digest])),
  };
}

// 跑一轮备份。没有内容变化就不产生新包——同一批数据连跑两次，总包数不变（幂等）。
// index 放在备份范围之外，只在轮次之间携带摘要与包计数，自身不会被打进包里。
export function runBackup(files, index = { digests: new Map(), packages: 0 }, opts) {
  const r = plan(files, index.digests, opts);
  const next = { digests: new Map(index.digests), packages: index.packages };
  let newPackage = false;
  if (r.count > 0) {
    for (const [p, d] of r.digests) next.digests.set(p, d);
    next.packages += 1; // 一轮变化只打一个差量包
    newPackage = true;
  }
  return { ...r, newPackage, packages: next.packages, index: next };
}

// —— 索引位置：备份根目录的上一级，即备份范围之外 ——
export function indexPathFor(backupRoot) {
  return `${backupRoot}/../backup-index.json`;
}
export function isInsideScope(p, backupRoot) {
  const norm = path.normalize(p);
  const root = path.normalize(backupRoot);
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return norm === root || norm.startsWith(prefix);
}
// 索引本身、以及任何落在备份根目录之外的路径，都不得进入备份。
export function isExcludedFromBackup(path, { backupRoot, indexPath = indexPathFor(backupRoot) } = {}) {
  return path === indexPath || !isInsideScope(path, backupRoot);
}

// 保留策略：三层时间格，近期留密、远期留疏，窗口由「需要回溯多久」定。
// 只看快照时间戳，与目录里文件多少无关；窗口之外的旧包 drop（合并或删除）。
export function retention(list, { horizonDays = 28, keepRecent = 3, now = Date.now() } = {}) {
  const horizon = horizonDays * DAY;
  const inHorizon = (x) => now - x.at <= horizon;
  const sorted = [...list].sort((a, b) => b.at - a.at);
  const keep = new Set();

  // 回溯窗口是硬边界：窗口之外的旧包一律不进任何一层。
  // 但最新一份无论多旧都留，保证始终存在可恢复点。
  const inWindow = sorted.filter(inHorizon);
  if (sorted[0]) keep.add(sorted[0].id);

  // 第一层：窗口内最近的若干份快照，最密。
  inWindow.slice(0, keepRecent).forEach((x) => keep.add(x.id));

  // 第二层：回溯窗口内每天一份。
  const seenDay = new Set();
  for (const x of sorted) {
    if (!inHorizon(x)) break;
    const day = new Date(x.at).toISOString().slice(0, 10);
    if (!seenDay.has(day)) { seenDay.add(day); keep.add(x.id); }
  }

  // 第三层：窗口内再按每周一份疏化，远期更稀。
  const seenWeek = new Set();
  for (const x of sorted) {
    if (!inHorizon(x)) continue;
    const t = new Date(x.at);
    const onejan = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    const w = Math.floor(((t - onejan) / DAY + onejan.getUTCDay()) / 7);
    const k = `${t.getUTCFullYear()}-${w}`;
    if (!seenWeek.has(k)) { seenWeek.add(k); keep.add(x.id); }
  }

  return {
    tiers: TIER_COUNT,
    keep: sorted.filter((x) => keep.has(x.id)).map((x) => x.id),
    drop: sorted.filter((x) => !keep.has(x.id)).map((x) => x.id),
  };
}

// 两种做法同口径各算一次空间占用与恢复复杂度，再按这两项排序：
// - full+incremental：一个全量加若干增量，省空间；恢复要先全量再按顺序重放增量。
// - keep-recent-full：只留最近 N 份全量，任取一份单步恢复，但每份都是全尺寸、占空间。
export function compareStrategies({ fullBytes, deltaBytes, increments, keepFull }) {
  return [
    { id: 'full+incremental', spaceBytes: fullBytes + deltaBytes * increments, recoverySteps: 1 + increments },
    { id: 'keep-recent-full', spaceBytes: fullBytes * keepFull, recoverySteps: 1 },
  ];
}
export function rankBy(strategies, key) {
  return [...strategies].sort((a, b) => a[key] - b[key]);
}
// 空间紧张取省空间的；要求恢复简单取单步的。两项各自排序，按首要约束选。
export function recommend(strategies, { prefer = 'space' } = {}) {
  const key = prefer === 'recovery' ? 'recoverySteps' : 'spaceBytes';
  return rankBy(strategies, key)[0];
}

// 校验：备份文件的摘要要和记录一致，不一致说明写入没完成。
export function verify(expected, actual) {
  if (!expected || !actual) return { ok: false, reason: 'missing' };
  if (expected.length !== actual.length) return { ok: false, reason: 'mismatch' };
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return diff === 0 ? { ok: true } : { ok: false, reason: 'mismatch' };
}

// 恢复点：只能恢复到「校验通过且完整」的那一份。
export function latestRestorable(backups) {
  const ok = backups.filter((b) => b.complete && b.verified).sort((a, b) => b.at - a.at);
  return ok[0] ?? null;
}
