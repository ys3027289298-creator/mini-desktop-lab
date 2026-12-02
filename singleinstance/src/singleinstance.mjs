
// 单实例：锁文件、第二实例参数转交、陈旧锁清理、崩溃恢复
export function tryAcquire(existing, { staleMs, now, pid = 1 }) {
  if (!existing) return { ok: true, owner: pid };
  if (now - existing.at >= staleMs) {
    // 上次进程崩溃没清理，锁过期可以接管
    return { ok: true, owner: pid, tookOver: true };
  }
  return { ok: false, holder: existing.pid };
}

// 参数转交：第二实例把参数排队给第一实例
export function forward(args, queue) {
  if (!Array.isArray(args)) return { ok: false, reason: 'bad_args' };
  queue.push(...args);
  return { ok: true, forwarded: args.length };
}

// 去重：同一批参数重复转交只处理一次
export function drainUnique(queue) {
  const seen = new Set();
  const out = [];
  for (const a of queue) {
    if (seen.has(a)) continue;
    seen.add(a);
    out.push(a);
  }
  queue.length = 0;
  return out;
}

// 激活窗口：第二实例启动时要把第一实例的窗口拉到前台
export function activateAction(hasVisibleWindow) {
  return hasVisibleWindow ? 'focus' : 'restore_and_focus';
}
