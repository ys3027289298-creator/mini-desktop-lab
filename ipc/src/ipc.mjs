
// 主进程与渲染进程通信：请求响应、超时、单向事件、通道白名单
export function createIPC({ timeoutMs = 100 } = {}) {
  const handlers = new Map();
  const listeners = new Map();
  const allowed = new Set();
  return {
    expose(channel) { allowed.add(channel); return this; },
    handle(channel, fn) {
      if (allowed.size && !allowed.has(channel)) return { ok: false, reason: 'not_exposed' };
      handlers.set(channel, fn);
      return { ok: true };
    },
    // 渲染进程调用主进程
    async invoke(channel, payload) {
      if (allowed.size && !allowed.has(channel)) throw new Error('channel not exposed: ' + channel);
      const fn = handlers.get(channel);
      if (!fn) throw new Error('no handler: ' + channel);
      let timer;
      const timeout = new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error('ipc timeout: ' + channel)), timeoutMs);
      });
      try { return await Promise.race([fn(payload), timeout]); }
      finally { clearTimeout(timer); }
    },
    on(channel, fn) { (listeners.get(channel) ?? listeners.set(channel, []).get(channel)).push(fn); },
    emit(channel, payload) { for (const fn of listeners.get(channel) ?? []) fn(payload); },
    listenerCount(channel) { return (listeners.get(channel) ?? []).length; },
  };
}
