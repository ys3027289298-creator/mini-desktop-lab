
// 冲突判定：按「版本号 + 内容摘要」，不按修改时间。
//
// 用时间判新旧的问题：两台机器时钟可能差几分钟；用户改完后可能过很久才同步；
// 服务端按最后修改时间保留晚的那份，早的那份被静默覆盖，用户看不到提示。
//
// 判定规则：两边版本相对共同基版本都推进过（不是「一边没动」），且摘要不同，
// 才是真冲突。摘要相同说明两边改成了同样的内容，不冲突。
//
// 判定键由「该文件的协作人数」决定：
//   - 单人文件（collaborators <= 1）：只有一个人会改，sha 不同就够，可先用时间戳兜底判断「谁更新」；
//   - 多人文件：必须走版本，时间戳不可靠。

export const MODE = { SINGLE: 'single', MULTI: 'multi' };
export const STRATEGY = { VERSION: 'version', MTIME: 'mtime', FIRST_WINS: 'first_wins', LAST_WINS: 'last_wins' };

function normRev(v) {
  return Number.isInteger(v) && v >= 0 ? v : null;
}

// 由协作人数（可协作的人 / 设备数）决定判定模式：>=2 人用版本链，单人才允许比时间。
export function conflictMode(collaborators = 1) {
  const n = Number.isInteger(collaborators) ? collaborators : 0;
  return n >= 2 ? MODE.MULTI : MODE.SINGLE;
}

// 核心判定。
// local/remote: { rev, hash, mtime? }；base: 共同祖先 { rev, hash }（可为 null，表示无共同祖先）。
// collaborators 决定 mode；mode 只影响「摘要相同但时间不同」这类退化情况，
// 真冲突（两边都推进且摘要不同）在两种模式下结论一致。
export function detectConflict(local, remote, base, { collaborators = 1, fileId } = {}) {
  const localRev = normRev(local?.rev);
  const remoteRev = normRev(remote?.rev);
  if (localRev === null || remoteRev === null) {
    return { conflict: false, error: 'bad_revision', fileId };
  }
  const baseRev = base ? normRev(base.rev) : 0;
  const baseHash = base?.hash ?? null;
  const localChanged = base ? localRev !== baseRev : true;
  const remoteChanged = base ? remoteRev !== baseRev : true;
  const sameHash = local?.hash === remote?.hash;
  const mode = conflictMode(collaborators);

  if (!localChanged && !remoteChanged) return { conflict: false, winner: 'none', mode, fileId };
  if (localChanged && !remoteChanged) return {
    conflict: false, winner: 'local', mode, fileId,
    localChanged: true, remoteChanged: false,
  };
  if (!localChanged && remoteChanged) return {
    conflict: false, winner: 'remote', mode, fileId,
    localChanged: false, remoteChanged: true,
  };

  // 两边都推进过
  if (sameHash) {
    // 同上同内容：合并为一条，不提示
    return {
      conflict: false, winner: 'same', mode, fileId,
      localChanged: true, remoteChanged: true, same: true,
      resolved: { rev: Math.max(localRev, remoteRev), hash: local.hash },
    };
  }

  // 真冲突。单人模式允许用 mtime 做「谁更新」的辅助排序，但结论仍是冲突、
  // 需要用户确认，不能静默保留一边。
  const conflict = {
    conflict: true, reason: 'both_advanced', mode, fileId,
    localChanged: true, remoteChanged: true,
    localRev, remoteRev,
    localHash: local?.hash ?? null, remoteHash: remote?.hash ?? null,
    baseRev, baseHash,
  };
  if (mode === MODE.SINGLE) {
    const lm = Number.isFinite(local?.mtime) ? local.mtime : null;
    const rm = Number.isFinite(remote?.mtime) ? remote.mtime : null;
    if (lm !== null && rm !== null && lm !== rm) conflict.newerByMtime = lm > rm ? 'local' : 'remote';
    else if (lm !== null && rm === null) conflict.newerByMtime = 'local';
    else if (rm !== null && lm === null) conflict.newerByMtime = 'remote';
  }
  return conflict;
}

// 判定键：把「按什么判」显式化，供 UI 与审计使用。
// 多人文件：version+hash；单人文件：hash（时间只作辅助）。
export function conflictKey(file, { collaborators = 1 } = {}) {
  const mode = conflictMode(collaborators);
  if (mode === MODE.MULTI) return { mode, fields: ['rev', 'hash'], fileId: file?.id ?? null };
  return { mode, fields: ['hash'], fileId: file?.id ?? null, advisory: ['mtime'] };
}

// 由「协作频率/人数」选策略：多人要版本链，单人可以按时间。
export function chooseStrategy({ collaborators = 1, collaborationFrequency = 0 } = {}) {
  if (collaborators >= 2 || collaborationFrequency > 0) return { strategy: STRATEGY.VERSION, mode: MODE.MULTI };
  return { strategy: STRATEGY.MTIME, mode: MODE.SINGLE };
}

// 策略对照：按「冲突率」与「用户感知」两项排序（越低越好，加权后综合分）。
// 两种策略：
//   first_wins（先到先得）——简单，但晚到的人白干；
//   last_wins（后写覆盖）——省事，但覆盖别人工作。
export function compareStrategies({ conflictRate = 0, userNoticed = 0, weights = { rate: 0.5, notice: 0.5 } } = {}) {
  const rows = [
    { strategy: STRATEGY.FIRST_WINS, conflictRate, userNoticed, lostWork: true },
    { strategy: STRATEGY.LAST_WINS, conflictRate: Math.min(1, conflictRate * 1.1), userNoticed: Math.min(1, userNoticed + 0.2), lostWork: true },
  ];
  const wr = weights.rate, wn = weights.notice;
  return rows
    .map((r) => ({ ...r, score: wr * r.conflictRate + wn * r.userNoticed }))
    .sort((a, b) => a.score - b.score);
}
