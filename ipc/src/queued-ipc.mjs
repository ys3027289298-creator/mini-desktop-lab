
// 带队列的 IPC：白名单 -> 入队 -> 并发受控执行 -> 超时；窗口销毁时遍历在途请求统一拒绝
import { createRequestQueue } from './queue.mjs';
import { createPrefixPolicy } from './policy.mjs';

export function createQueuedIPC({
  concurrency = 4,
  slowChannels = [],
  mode = 'priority', // 'priority' | 'channels'
  timeoutMs = 1000,
  policy = null,      // 见 policy.mjs；为空则不做方法+路径前缀校验
  onSchedule = null,
} = {}) {
  const handlers = new Map();
  const q = createRequestQueue(mode, { concurrency, slowChannels, onSchedule });
  let destroyed = false;
  // 在途台账：id -> entry，持有定时器与去重标记；超时与销毁都经它收敛
  const inflight = new Map();
  let seq = 0;

  function handle(channel, fn) {
    handlers.set(channel, fn);
    return { ok: true };
  }

  function invoke(channel, payload = {}) {
    if (destroyed) return Promise.reject(new Error('ipc destroyed: ' + channel));
    const fn = handlers.get(channel);
    if (!fn) return Promise.reject(new Error('no handler: ' + channel));
    if (policy) {
      const verdict = policy.check(channel, payload?.path);
      if (!verdict.ok) return Promise.reject(new Error('policy denied (' + verdict.reason + '): ' + channel));
    }
    const id = seq++;
    const entry = { channel, timer: null, settled: false };
    inflight.set(id, entry);
    const finish = () => {
      if (entry.settled) return true;
      entry.settled = true;
      clearTimeout(entry.timer);
      inflight.delete(id);
      return false;
    };

    // job 的成功/失败/超时三条路径都先过 finish 去重，再由队列条目做第二层幂等
    const job = () => new Promise((resolve, reject) => {
      entry.timer = setTimeout(() => {
        if (!finish()) reject(new Error('ipc timeout: ' + channel));
      }, timeoutMs);
      Promise.resolve()
        .then(() => fn(payload))
        .then(
          (v) => { if (!finish()) resolve(v); },
          (err) => { if (!finish()) reject(err); },
        );
    });

    // 队列销毁时排队中的 job 不会启动、在途的会被队列拒绝；两种情况都从这一个 Promise 外抛
    return q.enqueue(channel, job).catch((err) => {
      finish(); // 销毁路径同样要摘掉台账与定时器；队列条目已保证不会二次 reject
      throw err;
    });
  }

  // 窗口关闭：不靠超时兜底，立刻拒绝全部排队中与在途的回调，泄漏窗口收敛到一次函数调用
  function destroy(reason) {
    if (destroyed) return Promise.resolve();
    destroyed = true;
    const err = reason ?? new Error('ipc destroyed: window closed');
    // 先摘台账与定时器，保证超时不会在销毁之后触发；真正的 reject 由队列统一发出
    for (const e of inflight.values()) {
      e.settled = true;
      clearTimeout(e.timer);
    }
    inflight.clear();
    return q.destroy(err);
  }

  return {
    mode,
    handle,
    invoke,
    destroy,
    get pending() { return q.pending; },
    get inflight() { return q.inflight; },
    get queued() { return q.queued; },
    get isDestroyed() { return destroyed; },
  };
}

export { createPrefixPolicy, compilePolicy, createCompiledPolicy, blastRadius, choosePrefixDepth } from './policy.mjs';
