
// 同步状态机：状态按阶段推进，只有「服务端确认收到并落盘」才算已同步。
// 旧实现把「本地上传调用成功」当成已同步，那只证明数据发出去了，
// 服务端是否存下、另一台设备是否收到都不由它决定。
export const STAGE = {
  IDLE: 'idle',           // 有本地改动，尚未入队
  QUEUED: 'queued',       // 已进入上传队列（离线时停在这里）
  UPLOADING: 'uploading', // 正在发送
  SENT: 'sent',           // 本地发送成功——仅此而已，不是已同步
  SYNCED: 'synced',       // 服务端已确认收到并落盘，且带回服务端版本号与摘要
  FAILED: 'failed',       // 发送或确认失败，可重试
};

const STAGE_ORDER = [STAGE.IDLE, STAGE.QUEUED, STAGE.UPLOADING, STAGE.SENT, STAGE.SYNCED];

function base(fileId) {
  return { fileId, stage: STAGE.IDLE, localRev: 0, serverRev: 0, localHash: null, serverHash: null, attempts: 0 };
}

export function createSyncState(fileId) {
  return base(fileId);
}

// 本地改动：进入待上传
export function queue(state, { localRev, localHash } = {}) {
  if (!state) throw new TypeError('state required');
  return {
    ...state,
    stage: STAGE.QUEUED,
    localRev: localRev ?? state.localRev,
    localHash: localHash ?? state.localHash,
  };
}

export function startUpload(state) {
  return { ...state, stage: STAGE.UPLOADING, attempts: state.attempts + 1 };
}

// 本地发送成功：只到 SENT。绝不能在这里写成 SYNCED。
export function uploadSucceeded(state) {
  return { ...state, stage: STAGE.SENT };
}

export function uploadFailed(state, { retryable = true } = {}) {
  return { ...state, stage: retryable ? STAGE.FAILED : STAGE.FAILED, retryable };
}

// 服务端确认：必须带回服务端修订号与落盘摘要；摘要对不上说明服务端存的不是这份内容。
export function serverAck(state, { serverRev, serverHash } = {}) {
  if (!Number.isInteger(serverRev) || serverRev <= 0 || typeof serverHash !== 'string' || !serverHash) {
    return { ...state, stage: STAGE.FAILED, reason: 'bad_ack' };
  }
  if (serverHash !== state.localHash) {
    // 服务端落盘的摘要和本地发出去的不一致：视为失败，不能报已同步
    return { ...state, stage: STAGE.FAILED, reason: 'ack_hash_mismatch', serverRev, serverHash };
  }
  return { ...state, stage: STAGE.SYNCED, serverRev, serverHash, retryable: false };
}

// 唯一判定「已同步」的入口：阶段必须是 SYNCED 且服务端版本/摘要在场。
export function isSynced(state) {
  return state?.stage === STAGE.SYNCED
    && Number.isInteger(state.serverRev) && state.serverRev > 0
    && typeof state.serverHash === 'string' && state.serverHash === state.localHash;
}

export function isPending(state) {
  return state?.stage === STAGE.QUEUED || state?.stage === STAGE.UPLOADING;
}

// 对外展示：区分「正在同步」「已发送待确认」「已同步」「失败」「有冲突」。
export function displayStatus(state, { conflict = false } = {}) {
  if (conflict) return 'conflict';
  if (isSynced(state)) return 'synced';
  if (state?.stage === STAGE.FAILED) return 'error';
  if (isPending(state)) return 'syncing';
  if (state?.stage === STAGE.SENT) return 'awaiting-server-ack';
  return 'local-changes';
}

// 总状态：所有文件都确认落盘才算已同步；有冲突优先，其次是失败。
export function aggregateStatus(states, { conflicts = [] } = {}) {
  const list = states ?? [];
  if (conflicts.length > 0) return { status: 'conflict', conflicts: conflicts.length };
  if (list.some((s) => s.stage === STAGE.FAILED)) return { status: 'error' };
  if (list.some((s) => !isSynced(s))) return { status: 'syncing' };
  return { status: 'synced' };
}
