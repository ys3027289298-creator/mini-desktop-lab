
// 任务栏/程序坞：进度条、徽标、跳转列表、缩略图
export function taskbarProgress(done, total, state = 'normal') {
  if (state === 'indeterminate') return { state: 'indeterminate', value: 0 };
  if (state === 'paused' || state === 'error') return { state, value: 0 };
  if (total <= 0) return { state: 'none', value: 0 };
  return { state: 'normal', value: Math.min(1, done / total) };
}

// 徽标：值为 0 要清除徽标，不能显示 0
export function badge(n) {
  if (!n || n <= 0) return { clear: true };
  return { clear: false, count: n, text: n > 99 ? '99+' : String(n) };
}

// 跳转列表：最近文件最多 10 条，超了从最旧删
export function recentItems(items, { max = 10 } = {}) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (seen.has(it.path)) continue;
    seen.add(it.path);
    out.push(it);
    if (out.length >= max) break;
  }
  return out;
}

// 缩略图：窗口最小化时也要能刷新，否则显示旧画面
export function shouldRefreshThumb(visible, lastPaintAt, now, { staleMs = 1000 } = {}) {
  if (visible) return false;
  return now - lastPaintAt > staleMs;
}

// 任务结束的全部出口：成功、失败、取消。清理只能挂在统一出口，不能只挂完成事件
export const TASK_END_REASONS = Object.freeze(['success', 'error', 'cancelled']);

// 残留概率 = 未被清理的路径数 / 总路径数：分支越多，漏清一条的占比越高
// 旧实现取消走另一条路径没清：3 条路径漏 1 条，残留概率 1/3
export function residualRisk(paths) {
  if (!paths.length) return 0;
  const uncleared = paths.filter((p) => !p.cleared).length;
  return uncleared / paths.length;
}

// 任务进度控制器：开始置正常态；结束只有 finish 一个出口，成功/失败/取消都清进度
export function createTaskProgress() {
  let active = null;
  const calls = [];

  return {
    start(taskId, { done = 0, total = 1 } = {}) {
      const display = taskbarProgress(done, total, 'normal');
      active = { taskId, ...display };
      calls.push({ taskId, op: 'start', display: { ...display } });
      return { ...active };
    },
    update(taskId, done, total, mode = 'normal') {
      if (!active || active.taskId !== taskId) return { ok: false, reason: 'no_such_task' };
      const display = taskbarProgress(done, total, mode);
      active = { taskId, ...display };
      calls.push({ taskId, op: 'update', display: { ...display } });
      return { ok: true, display: { ...display } };
    },
    // 统一出口：不管哪种结束原因都下发 none；哪怕进度已经停在 100% 也一样清，否则像卡死
    finish(taskId, reason = 'success') {
      if (!active || active.taskId !== taskId) return { ok: false, reason: 'no_such_task' };
      const display = { state: 'none', value: 0 };
      calls.push({ taskId, op: 'finish', reason, display: { ...display } });
      active = null;
      return { ok: true, reason, display };
    },
    current: () => (active ? { ...active } : null),
    calls: () => calls.map((c) => ({ ...c, display: { ...c.display } })),
  };
}

// 进度状态的绑定层级是应用（app），不是窗口：窗口最小化到托盘会被销毁、恢复时重建，
// 句柄一变，绑在窗口上的进度条就丢了
export const STATE_BINDING_LEVEL = 'app';

// 应用级进度状态：窗口销毁/重建不丢状态，重建后重放一次即可恢复显示
export function createAppProgressStore({ apply } = {}) {
  let handle = null;
  let snapshot = { state: 'none', value: 0 };
  const history = [];

  function dispatch() {
    if (handle !== null && apply) apply(handle, { ...snapshot });
  }

  return {
    bindWindow(h) { handle = h; },
    // 窗口重建：句柄换了，把应用级当前状态向新句柄重放一遍
    rebindWindow(h) {
      handle = h;
      dispatch();
      return { ...snapshot };
    },
    handle: () => handle,
    snapshot: () => ({ ...snapshot }),
    set(next) {
      // 先写应用级事实来源，再向当前窗口下发：窗口销毁期间调用也不丢状态
      snapshot = { state: next.state ?? 'none', value: next.value ?? 0 };
      history.push({ ...snapshot });
      dispatch();
      return { ...snapshot };
    },
    clear() {
      return this.set({ state: 'none', value: 0 });
    },
    // 纯重放：同一状态重放任意次，得到的显示命令必须完全一致
    replay: () => ({ ...snapshot }),
    history: () => history.map((s) => ({ ...s })),
  };
}

// 任务栏集成接口封装：某些安装方式没注册系统任务栏接口，调用不抛错、静默失败。
// 所以可用性看「调用返回的状态」，不是看有没有异常；不可用就改走应用内提示
export function createTaskbarBridge(transport, { onFallback } = {}) {
  let available = true;
  return {
    get available() { return available; },
    setProgress(display, inAppHint = null) {
      let r;
      try {
        r = transport.setProgress(display);
      } catch {
        // 异常只作兜底信号，正常判断依据始终是返回状态
        r = { ok: false, reason: 'threw' };
      }
      if (r && r.ok) {
        available = true;
        return { displayed: true, fallback: false, display };
      }
      available = false;
      const reason = r?.reason ?? 'unsupported';
      if (onFallback) onFallback({ display, reason, hint: inAppHint });
      return { displayed: false, fallback: true, reason, hint: inAppHint };
    },
  };
}

// 反例：进度停在 100% 却不清掉，用户会以为任务卡死；宽限期结束仍是满进度即判定残留
export function isStuckAtFull(display, { finishedAt, now, graceMs = 0 } = {}) {
  if (!display || display.state === 'none' || display.value < 1) return false;
  if (finishedAt == null) return false; // 还在跑，满进度但任务未结束不算残留
  return now - finishedAt > graceMs;
}

// 两种提示方式各按可见性、兼容性打 0~1 的分：
// 任务栏进度条直观、细则信息多但依赖系统接口；托盘角标兼容好但表达力弱
export const HINT_OPTIONS = Object.freeze([
  Object.freeze({ id: 'taskbar-progress', visibility: 0.95, compatibility: 0.55 }),
  Object.freeze({ id: 'tray-badge', visibility: 0.55, compatibility: 0.9 }),
]);

// 按可见性、兼容性两项加权总分排序选一个；平分按 id 字典序，保证选择确定
export function rankHints(options = HINT_OPTIONS, { wVisibility = 0.5, wCompatibility = 0.5 } = {}) {
  return options
    .map((o) => ({
      id: o.id,
      visibility: o.visibility,
      compatibility: o.compatibility,
      score: o.visibility * wVisibility + o.compatibility * wCompatibility,
    }))
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function chooseHint(options, weights) {
  const [top] = rankHints(options, weights);
  return top ? top.id : null;
}

// 结合接口可用性：可用才上信息更丰富的进度条，不可用直接退到兼容好的托盘角标
export function pickHint({ interfaceAvailable }, options = HINT_OPTIONS, weights) {
  if (!interfaceAvailable) return 'tray-badge';
  return chooseHint(options, weights);
}
