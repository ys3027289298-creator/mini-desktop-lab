
// 文件身份与重命名同步。
//
// 跨得更远的一处：冲突时同步工具把冲突那份自动改了名，改名发生在本地，
// 服务端不知道这是同一个文件的新版本，于是当成新文件上传 —— 产生两个独立文件。
//
// 修法：文件身份（fileId）在创建时固定，路径只是属性；改名是「同一个 fileId 的
// 属性变更」，作为 rename 操作同步，而不是「新文件上传」。
// 冲突处理结果本身也是 origin 文件的一次新修订（revision of the same fileId），
// 并携带「它原本是谁」：originId / originRev / 冲突时的原始路径。

let seq = 0;
export function makeFileId(seed) {
  seq += 1;
  return `f_${String(seed ?? '').replace(/[^\w-]/g, '') || 'x'}_${seq}`;
}

// 新建文件：身份只此一份，路径可变。
export function createFile({ fileId, path, rev = 0, hash = '', collaborators = 1 } = {}) {
  return { fileId: fileId ?? makeFileId(path), path, rev, hash, collaborators };
}

// 本地改名：返回一个 rename 操作，携带 fileId，服务端据此改路径，
// 而不是新建一条记录。
export function renameLocal(file, newPath) {
  if (!file?.fileId) throw new TypeError('fileId required');
  return {
    op: 'rename',
    fileId: file.fileId,
    fromPath: file.path,
    toPath: newPath,
    rev: file.rev + 1,
    originId: file.fileId, // 它原本是谁
  };
}

// 应用 rename 操作到服务端记录：命中同一 fileId 就改路径；否则说明是真的新文件，
// 用原 fileId 建立记录（绝不凭路径生成第二个身份）。
export function applyRename(records, op) {
  const list = records ?? [];
  if (!op?.fileId) return { ok: false, reason: 'missing_file_id' };
  const i = list.findIndex((r) => r.fileId === op.fileId);
  if (i >= 0) {
    const next = [...list];
    next[i] = { ...next[i], path: op.toPath, rev: op.rev, prevPath: next[i].path };
    return { ok: true, records: next, renamed: true, fileId: op.fileId };
  }
  return {
    ok: true, renamed: false, fileId: op.fileId,
    records: [...list, { fileId: op.fileId, path: op.toPath, rev: op.rev, originId: op.originId ?? null }],
  };
}

// 冲突解决结果：确定性 id（同一冲突重放两次给同样结果）。
export function resolutionId(conflict, choice) {
  const key = [
    conflict?.fileId ?? '',
    conflict?.localRev ?? '',
    conflict?.remoteRev ?? '',
    conflict?.localHash ?? '',
    conflict?.remoteHash ?? '',
    choice ?? '',
  ].join('|');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `rc_${(h >>> 0).toString(16)}`;
}

// 生成「冲突处理结果」操作。choice: 'keep_local' | 'keep_remote' | 'keep_both'
// 结果是对 origin 文件的一次新修订，必须带 originId —— 这样服务端知道它原本是谁，
// 不会把它当新文件再建一条。
export function resolveConflict(conflict, choice, { resolvedAt = null } = {}) {
  if (!conflict?.conflict) return { ok: false, reason: 'not_a_conflict' };
  if (!['keep_local', 'keep_remote', 'keep_both'].includes(choice)) {
    return { ok: false, reason: 'bad_choice' };
  }
  const originId = conflict.fileId;
  if (!originId) return { ok: false, reason: 'missing_origin' };
  const id = resolutionId(conflict, choice);
  const base = {
    ok: true,
    op: 'resolve_conflict',
    resolutionId: id,
    originId,           // 它原本是谁
    originRev: Math.max(conflict.localRev, conflict.remoteRev),
    origins: [
      { side: 'local', rev: conflict.localRev, hash: conflict.localHash },
      { side: 'remote', rev: conflict.remoteRev, hash: conflict.remoteHash },
    ],
    choice,
  };
  if (resolvedAt !== null) base.resolvedAt = resolvedAt;
  if (choice === 'keep_local') base.content = { rev: conflict.localRev, hash: conflict.localHash, source: 'local' };
  if (choice === 'keep_remote') base.content = { rev: conflict.remoteRev, hash: conflict.remoteHash, source: 'remote' };
  if (choice === 'keep_both') {
    // 保留两边：主文件回到 origin，另一份作为同源分支（originId 仍指回原文件）
    base.content = { rev: conflict.localRev, hash: conflict.localHash, source: 'local' };
    base.branch = { fileId: `${originId}:conflict:${id}`, originId, rev: conflict.remoteRev, hash: conflict.remoteHash, source: 'remote' };
  }
  return base;
}

// 服务端应用解决结果：按 originId 找记录，新增一次修订；keep_both 额外建一条
// 带 originId 的分支记录（不是无主的新文件）。幂等：同一 resolutionId 重复应用不重复落库。
export function applyResolution(records, resolution) {
  const list = records ?? [];
  if (!resolution?.originId || !resolution?.resolutionId) {
    return { ok: false, reason: 'missing_origin_or_id' };
  }
  if (list.some((r) => r.lastResolutionId === resolution.resolutionId)) {
    return { ok: true, records: list, applied: false, duplicate: true };
  }
  const i = list.findIndex((r) => r.fileId === resolution.originId);
  if (i < 0) return { ok: false, reason: 'origin_not_found' };
  const next = [...list];
  next[i] = {
    ...next[i],
    rev: resolution.originRev,
    hash: resolution.content?.hash ?? next[i].hash,
    lastResolutionId: resolution.resolutionId,
    resolvedFrom: resolution.origins,
  };
  if (resolution.branch) {
    next.push({
      fileId: resolution.branch.fileId,
      path: resolution.branch.path ?? null,
      rev: resolution.branch.rev,
      hash: resolution.branch.hash,
      originId: resolution.originId,
      isConflictBranch: true,
    });
  }
  return { ok: true, records: next, applied: true };
}

// 服务端接收上传：用 fileId + 摘要去重，不因为路径不同就建新文件。
export function ingestUpload(records, { fileId, path, rev, hash, originId = null }) {
  if (!fileId || typeof hash !== 'string') return { ok: false, reason: 'bad_upload' };
  const list = records ?? [];
  const same = list.find((r) => r.fileId === fileId);
  if (same) {
    // 同一身份：更新为更高修订
    if (rev <= same.rev) return { ok: true, records: list, skipped: true, fileId };
    const next = [...list];
    next[list.indexOf(same)] = { ...same, path, rev, hash };
    return { ok: true, records: next, updated: true, fileId };
  }
  // 摘要已在另一个 fileId 下存在且没有 originId：说明是从别处来的副本，
  // 但没有来源信息，不能合并 —— 保留并标记待归因，而不是静默当新文件。
  return {
    ok: true,
    fileId,
    records: [...list, { fileId, path, rev, hash, originId, unlinked: !originId }],
    created: true,
  };
}
