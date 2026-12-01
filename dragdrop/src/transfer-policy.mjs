// 主进程转交开销模型：T(S) = C + S/B
// C：每条消息的固定开销（ms）；B：通道带宽（bytes/ms）。
// 切换阈值 S* = C·B：S <= S* 时固定开销主导，可传内容；S > S* 带宽主导，改传句柄/路径。
// 默认参数是 Electron IPC 的工程校准区间中值，须在目标机器用 bench/ipc-bench.mjs 实测替换。
const DEFAULTS = {
  fixedCostMs: 0.3, // 校准区间 0.1~0.5 ms
  bandwidthBytesPerMs: 500_000, // 约 500 MB/s，校准区间 300~700 MB/s
  handleBytes: 512, // 句柄/路径消息的等效大小
};

// 单次转交耗时（ms）
export function transferMs(payloadBytes, { fixedCostMs = DEFAULTS.fixedCostMs, bandwidthBytesPerMs = DEFAULTS.bandwidthBytesPerMs } = {}) {
  if (payloadBytes < 0 || bandwidthBytesPerMs <= 0 || fixedCostMs < 0) return NaN;
  return fixedCostMs + payloadBytes / bandwidthBytesPerMs;
}

// 切换阈值 S* = C·B；低于等于阈值传内容，高于传句柄
export function thresholdBytes({ fixedCostMs = DEFAULTS.fixedCostMs, bandwidthBytesPerMs = DEFAULTS.bandwidthBytesPerMs } = {}) {
  if (bandwidthBytesPerMs <= 0 || fixedCostMs < 0) return NaN;
  return fixedCostMs * bandwidthBytesPerMs;
}

// 传输方式决策。content = 直接读但随大小线性变慢；handle = 恒定小开销但目标需有权限访问句柄
export function chooseTransfer(payloadBytes, opts = {}) {
  const handleBytes = opts.handleBytes ?? DEFAULTS.handleBytes;
  const sStar = thresholdBytes(opts);
  if (!Number.isFinite(sStar)) return { mode: 'invalid', reason: 'bad_params' };
  const contentMs = transferMs(payloadBytes, opts);
  const handleMs = transferMs(handleBytes, opts);
  if (payloadBytes <= sStar) {
    return { mode: 'content', contentMs, handleMs, thresholdBytes: sStar };
  }
  return { mode: 'handle', contentMs, handleMs, thresholdBytes: sStar };
}

export { DEFAULTS as TRANSFER_DEFAULTS };
