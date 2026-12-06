
// 会议采集进程的生命周期治理：
// 视图只是采集进程的一个视图，关闭视图不等于结束采集。
// 正常关闭走显式控制消息，强杀/崩溃走反向探活，权限回收走系统回调或轮询。

// 退出路径全集：任何一套架构都要逐条回答「采集停没停、多久停」
export const EXIT_PATHS = [
  'normal_close',   // 用户点关闭，视图仍活着，有机会发消息
  'force_kill',     // 主进程被强杀，应用无法拦截，没有任何清理钩子
  'crash',          // 主进程崩溃，视图销毁的间接调用不会触发
  'view_background',// 进程还在，视图切后台，用户误以为已关闭
  'permission_off', // 用户在系统设置里回收麦克风权限
];

// 每种治理机制负责覆盖的退出路径
export const MECHANISM_PATHS = {
  control_message: ['normal_close'],
  watchdog: ['force_kill', 'crash'],
  tray_indicator: ['view_background'],
  permission_guard: ['permission_off'],
};

// 退出路径覆盖率：按机制逐项核对，间接调用（视图销毁）一条强杀路径都覆盖不到
export function coverageOf(paths) {
  const hit = new Set(paths);
  const covered = EXIT_PATHS.filter((p) => hit.has(p));
  return { covered, ratio: covered.length / EXIT_PATHS.length };
}

// 架构候选对照：指标只有两个——退出路径覆盖率、耦合度（跨生命周期绑定的数量）
export const ARCHITECTURES = {
  // 反例：只在视图销毁时停采集，崩溃和强杀都不会触发销毁回调
  view_destroy_only: {
    coupling: 1,
    paths: ['normal_close', 'view_background', 'permission_off'],
  },
  // 方案一：采集独立进程，显式控制消息 + 反向探活，绑定关系不再只在启动时做一次
  separate_worker: {
    coupling: 1,
    paths: [
      ...MECHANISM_PATHS.control_message,
      ...MECHANISM_PATHS.watchdog,
      ...MECHANISM_PATHS.tray_indicator,
      ...MECHANISM_PATHS.permission_guard,
    ],
  },
  // 方案二：采集放进主进程，进程死采集自然死，但音频管道与 UI 同生命周期、同崩溃域
  in_main_process: {
    coupling: 3,
    paths: [
      ...MECHANISM_PATHS.control_message,
      ...MECHANISM_PATHS.watchdog,
      ...MECHANISM_PATHS.tray_indicator,
      ...MECHANISM_PATHS.permission_guard,
    ],
  },
};

export function scoreArchitecture(spec) {
  const { ratio } = coverageOf(spec.paths);
  return { coverage: ratio, coupling: spec.coupling };
}

// 覆盖率高者胜；覆盖率相同取耦合度低的
export function chooseArchitecture(candidates = ARCHITECTURES) {
  let winner = null;
  for (const [name, spec] of Object.entries(candidates)) {
    const score = scoreArchitecture(spec);
    if (!winner
      || score.coverage > winner.score.coverage
      || (score.coverage === winner.score.coverage && score.coupling < winner.score.coupling)) {
      winner = { name, score };
    }
  }
  return winner;
}

// 显式控制总线：客户端 → 服务端 → 采集进程，关闭是一条明确的控制消息，
// 不是视图销毁时的间接调用；每一跳都留痕，事后能查消息有没有送达
export function createControlBus({ latencyMs = 0, now = () => Date.now() } = {}) {
  const delivered = [];
  const stopped = new Set();
  return {
    sendStop(sessionId, at = now()) {
      const arrivedAt = at + latencyMs;
      const msg = { type: 'stop', sessionId, at, arrivedAt, hops: ['client', 'server', 'capture'] };
      delivered.push(msg);
      stopped.add(sessionId);
      return msg;
    },
    isStopped(sessionId) { return stopped.has(sessionId); },
    deliveredTo(role) { return delivered.filter((m) => m.hops.includes(role)); },
    get log() { return delivered; },
  };
}

// 探活间隔由可接受的最长残留时间定出：残留上界等于一个完整间隔，均值是半个
export function probeInterval(maxResidualMs) {
  if (!(maxResidualMs > 0)) throw new Error('maxResidualMs must be positive');
  return maxResidualMs;
}

// 探活要足够轻：一次探活的开销占采集预算的比例不得超过上限，不能为探活牺牲采集性能
export function probeIsLight({ probeCostMs, captureBudgetMs, maxOverhead = 0.05 }) {
  return probeCostMs / captureBudgetMs <= maxOverhead;
}

// 反向探活：采集进程定期检查主进程是否还在，主进程不在就自己退出。
// tick 由注入时钟驱动，测试里不依赖真实定时器，重放结果完全确定
export function createWatchdog({ intervalMs, isAlive, now = () => Date.now() }) {
  let nextProbeAt = now() + intervalMs;
  const events = [];
  return {
    tick(at = now()) {
      if (at < nextProbeAt) return { action: 'wait' };
      nextProbeAt += intervalMs;
      if (isAlive(at)) return { action: 'alive', at };
      const e = { type: 'exit', reason: 'parent_gone', at };
      events.push(e);
      return e;
    },
    get events() { return events; },
    get nextProbeAt() { return nextProbeAt; },
  };
}

// 权限感知：优先注册系统权限变更回调，回调即时；不支持回调的平台只能定期轮询，
// 轮询间隔由权限变更的紧急程度定出
export function createPermissionGuard({ supportsCallback = true, pollIntervalMs = 0, now = () => Date.now() } = {}) {
  let granted = true;
  let nextPollAt = now() + pollIntervalMs;
  const events = [];
  const stop = (at, source) => {
    const e = { type: 'stop', reason: 'permission_revoked', source, at };
    events.push(e);
    granted = false;
    return e;
  };
  return {
    // 系统回调：权限一回收就触发，采集进程立即停止
    onPermissionChange(grantedNow, at = now()) {
      if (supportsCallback && granted && !grantedNow) return stop(at, 'callback');
      granted = grantedNow;
      return null;
    },
    // 无回调平台的兜底：到点轮询一次
    poll(grantedNow, at = now()) {
      if (supportsCallback || at < nextPollAt) return { action: 'skip' };
      nextPollAt += pollIntervalMs;
      if (granted && !grantedNow) return stop(at, 'poll');
      granted = grantedNow;
      return { action: 'no_change' };
    },
    get granted() { return granted; },
    get events() { return events; },
  };
}

// 常驻托盘状态：区分正在采集与空闲，视图切后台也看得见，减少「以为关了其实在采」
export function createTrayIndicator() {
  let state = 'idle';
  return {
    setCapturing() { state = 'capturing'; return state; },
    setIdle() { state = 'idle'; return state; },
    get state() { return state; },
  };
}

// 时长分布上的分位点：提醒阈值取九成会议都不超过的时长
export function percentile(durations, q) {
  const sorted = [...durations].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[idx];
}

// 超时提醒只弹一次：反复弹会让用户直接关掉通知权限
export function createDurationGuard({ thresholdMs, now = () => Date.now() }) {
  let reminded = false;
  return {
    check(elapsedMs) {
      if (!reminded && elapsedMs >= thresholdMs) {
        reminded = true;
        return { remind: true, at: now() };
      }
      return { remind: false };
    },
    get reminded() { return reminded; },
  };
}

// 会话表：退出事件写进数据库，事后能查；非用户主动结束的会话标记为异常退出
export function createSessionStore() {
  const rows = new Map();
  return {
    start(id, at) { rows.set(id, { id, startedAt: at, status: 'capturing' }); return rows.get(id); },
    end(id, at, reason) {
      const row = rows.get(id);
      if (!row) return null;
      row.endedAt = at;
      row.exitReason = reason;
      row.status = reason === 'user_stop' ? 'ended' : 'abnormal';
      return row;
    },
    get(id) { return rows.get(id) ?? null; },
    abnormal() { return [...rows.values()].filter((r) => r.status === 'abnormal'); },
  };
}

// 退出路径重放：同一串路径重放两次必须给出同样的残留时长。
// 正常关闭由控制消息送达决定；强杀/崩溃的残留是死亡时刻到下一次探活的距离；
// 视图切后台采集不停止，残留记为无穷；权限回收按回调或轮询计算
export function replayExit(path, {
  deathAt,
  intervalMs,
  controlLatencyMs = 0,
  closeAt = 0,
  pollIntervalMs = 0,
  permissionAt = 0,
  callbackSupported = true,
} = {}) {
  if (path === 'normal_close') {
    return { stopped: true, residualMs: controlLatencyMs };
  }
  if (path === 'force_kill' || path === 'crash') {
    const nextProbeAt = (Math.floor(deathAt / intervalMs) + 1) * intervalMs;
    return { stopped: true, residualMs: nextProbeAt - deathAt };
  }
  if (path === 'permission_off') {
    if (callbackSupported) return { stopped: true, residualMs: 0 };
    const nextPollAt = (Math.floor(permissionAt / pollIntervalMs) + 1) * pollIntervalMs;
    return { stopped: true, residualMs: nextPollAt - permissionAt };
  }
  // view_background：进程还在、采集继续，没有任何停止事件
  return { stopped: false, residualMs: Infinity };
}

// 探活残留的均值：死亡时刻在一个间隔内均匀分布时，平均残留正好是半个间隔
export function averageProbeResidual(intervalMs) {
  let sum = 0;
  for (let deathAt = 0; deathAt < intervalMs; deathAt++) sum += replayExit('force_kill', { deathAt, intervalMs }).residualMs;
  return sum / intervalMs;
}

// 三项误差都不超过两成：关闭通知延迟、探活平均残留、权限感知延迟
export function withinTolerance(actualMs, expectedMs, epsilon = 0.2) {
  return Math.abs(actualMs - expectedMs) / expectedMs <= epsilon;
}
