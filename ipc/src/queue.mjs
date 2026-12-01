
// 请求队列：并发上限、慢通道隔离、可复现调度、销毁时统一拒绝在途请求
// 可复现的关键：每个请求入队即分配单调序号，所有出队决策只依赖序号与通道，不依赖时钟。

// 单个队列条目的幂等结算包装：resolve/reject 无论被调用多少次，只有第一次生效
function makeEntry(seq, channel, job, resolve, reject) {
  let settled = false;
  return {
    seq,
    channel,
    job,
    resolve(v) { if (!settled) { settled = true; resolve(v); } },
    reject(err) { if (!settled) { settled = true; reject(err); } },
    get settled() { return settled; },
  };
}

// 销毁结算器：destroy 本身必须返回一个已 settle 的 Promise。
// 底层 job 可能永不结束（外部资源无法取消），绝不能等它的 finally——否则 ESM 顶层 await 会挂死，
// Node 在事件循环耗尽后以非零码退出。回调拒绝与 job 生命周期在这里解耦。
function createDestroyLatch() {
  let settle;
  const p = new Promise((res) => { settle = res; });
  return { promise: p, settle };
}

// 实现 A：单队列 + 快慢两条优先级车道，车道内严格 FIFO（按序号）
export function createPriorityQueue({ concurrency, slowChannels = [], onSchedule = null } = {}) {
  if (!(concurrency >= 1)) throw new Error('concurrency 必须 >= 1');
  const slow = new Set(slowChannels);
  const fastLane = [];
  const slowLane = [];
  const active = new Map(); // seq -> entry
  // 确定性预留规则：慢车道至少能占到 floor(C/2) 个在途槽，避免严格优先级把慢通道饿死；
  // C=1 时预留为 0，单槽下快车道严格优先，慢车道只在快车道空时才运行
  const reserve = Math.floor(concurrency / 2);
  let running = 0;
  let seq = 0;
  let destroyed = false;
  let destroyReason = null;
  const latch = createDestroyLatch();

  function activeSlowCount() {
    let n = 0;
    for (const e of active.values()) if (slow.has(e.channel)) n++;
    return n;
  }

  // 调度器：纯规则，同一入队序列重放必然得到同一出队序列
  function pickNext() {
    if (slowLane.length && activeSlowCount() < reserve) return slowLane.shift();
    if (fastLane.length) return fastLane.shift();
    if (slowLane.length) return slowLane.shift();
    return null;
  }

  function pump() {
    while (!destroyed && running < concurrency) {
      const e = pickNext();
      if (!e) break;
      running++;
      active.set(e.seq, e);
      onSchedule?.(e.seq, e.channel);
      Promise.resolve()
        .then(() => e.job())
        .then((v) => e.resolve(v), (err) => e.reject(err)) // 幂等：晚到的 settle 被吞掉
        .finally(() => {
          active.delete(e.seq);
          running--;
          if (!destroyed) pump();
        });
    }
  }

  function enqueue(channel, job) {
    if (destroyed) return Promise.reject(destroyReason);
    return new Promise((resolve, reject) => {
      const e = makeEntry(seq++, channel, job, resolve, reject);
      (slow.has(channel) ? slowLane : fastLane).push(e);
      pump();
    });
  }

  function destroy(reason) {
    if (destroyed) return latch.promise;
    destroyed = true;
    destroyReason = reason ?? new Error('queue destroyed');
    for (const e of slowLane.splice(0)) e.reject(destroyReason);
    for (const e of fastLane.splice(0)) e.reject(destroyReason);
    // 在途 job 无法真正取消：立即拒绝其回调释放持有方；job 随后结束时的二次 settle 被幂等吞掉。
    // latch 不等 job 结束——它可能永不 settle，等它会把 destroy 的调用方挂死。
    for (const e of active.values()) e.reject(destroyReason);
    latch.settle();
    return latch.promise;
  }

  return {
    mode: 'priority',
    enqueue,
    destroy,
    pickNext, // 导出给复杂度度量与单测
    get queued() { return fastLane.length + slowLane.length; },
    get inflight() { return active.size; },
    get pending() { return fastLane.length + slowLane.length + active.size; },
  };
}

// 实现 B：按通道分多条队列，通道间确定性轮询，慢通道天然只堵自己那条队列
export function createChannelQueue({ concurrency, slowChannels = [], onSchedule = null } = {}) {
  if (!(concurrency >= 1)) throw new Error('concurrency 必须 >= 1');
  const slow = new Set(slowChannels);
  const channels = new Map(); // name -> { name, entries, slow }
  const order = [];           // 通道首次出现顺序，保证轮询确定性
  const active = new Map();
  let rrCursor = 0;
  let running = 0;
  let seq = 0;
  let destroyed = false;
  let destroyReason = null;
  const latch = createDestroyLatch();

  function ensureChannel(name) {
    let c = channels.get(name);
    if (!c) {
      c = { name, entries: [], slow: slow.has(name) };
      channels.set(name, c);
      order.push(name);
    }
    return c;
  }

  // 调度器：从游标起按固定通道序找第一个非空队列，取队头后游标后置一位
  function pickNext() {
    const n = order.length;
    for (let i = 0; i < n; i++) {
      const idx = (rrCursor + i) % n;
      const c = channels.get(order[idx]);
      if (c.entries.length) {
        rrCursor = (idx + 1) % n;
        return c.entries.shift();
      }
    }
    return null;
  }

  function pump() {
    while (!destroyed && running < concurrency) {
      const e = pickNext();
      if (!e) break;
      running++;
      active.set(e.seq, e);
      onSchedule?.(e.seq, e.channel);
      Promise.resolve()
        .then(() => e.job())
        .then((v) => e.resolve(v), (err) => e.reject(err))
        .finally(() => {
          active.delete(e.seq);
          running--;
          if (!destroyed) pump();
        });
    }
  }

  function enqueue(channel, job) {
    if (destroyed) return Promise.reject(destroyReason);
    return new Promise((resolve, reject) => {
      const e = makeEntry(seq++, channel, job, resolve, reject);
      ensureChannel(channel).entries.push(e);
      pump();
    });
  }

  function destroy(reason) {
    if (destroyed) return latch.promise;
    destroyed = true;
    destroyReason = reason ?? new Error('queue destroyed');
    for (const c of channels.values()) for (const e of c.entries.splice(0)) e.reject(destroyReason);
    for (const e of active.values()) e.reject(destroyReason);
    latch.settle(); // 不等可能永不结束的 job，避免销毁调用方被挂死
    return latch.promise;
  }

  return {
    mode: 'channels',
    enqueue,
    destroy,
    pickNext,
    get queued() { let n = 0; for (const c of channels.values()) n += c.entries.length; return n; },
    get inflight() { return active.size; },
    get pending() { return this.queued + active.size; },
  };
}

export function createRequestQueue(mode = 'priority', opts = {}) {
  if (mode === 'channels') return createChannelQueue(opts);
  if (mode === 'priority') return createPriorityQueue(opts);
  throw new Error('未知队列模式: ' + mode);
}
