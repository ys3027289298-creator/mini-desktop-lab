
// 单实例：锁有效性看持有者进程、意图转交、按配置位置定锁路径。
//
// 三条结论：
// 1) 锁有效 ⇔ 锁文件存在 ∧ 能解析出 pid ∧ 该进程仍在运行。
//    只按「文件存在」或「时间戳新旧」判断，都会在崩溃/被杀后误判：
//    前者永远拿不回残留锁，后者会在持有者还活着时重复启动。
// 2) 后启动的实例不退出：把「用户想打开」的意图转交给先启动的实例，
//    对方窗口还没建好就先排队，窗口可用后再处理并拉到前台。
// 3) 锁的位置由「配置目录」派生，与程序路径无关；绿色版和安装版共用配置，
//    所以也必须共用同一把锁。
import { readFileSync, writeFileSync, unlinkSync, linkSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_STALE_MS = 10_000;
export const INTENT_QUEUE_LIMIT = 256;
export const FORWARD_RETRY_MS = 250;

// ---------- 锁的位置：按配置，不按程序 ----------

// Windows 上同一个路径可能有大小写和分隔符差异，要先归一，否则两把锁互不可见。
export function normalizeConfigDir(dir, { platform = 'linux' } = {}) {
  if (typeof dir !== 'string') return null;
  let d = dir.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!d) return null;
  return platform === 'win32' ? d.toLowerCase() : d;
}

export function lockPath(configDir, { platform = 'linux' } = {}) {
  const d = normalizeConfigDir(configDir, { platform });
  if (!d) return null;
  return `${d}/.singleinstance.lock`;
}

// ---------- 锁的内容 ----------

export function serializeLock(record) {
  return JSON.stringify({ pid: record.pid, at: record.at ?? null, id: record.id ?? null });
}

export function parseLock(text) {
  try {
    const r = JSON.parse(text);
    if (!r || typeof r !== 'object' || !Number.isFinite(r.pid)) return null;
    return { pid: r.pid, at: Number.isFinite(r.at) ? r.at : null, id: r.id ?? null };
  } catch {
    return null;
  }
}

// 兼容各平台：ESRCH 表示进程不在；EPERM 表示进程在但没权限查看。
export function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === 'ESRCH') return false;
    if (e.code === 'EPERM') return true;
    return undefined;
  }
}

// 判据：文件在且记录可解析且持有者活着。只判断文件存在不够：
// 被强制结束的进程会留下文件，下次启动会误判为「已有实例」。
// 探测不到（无探测函数、权限不足、pid 在别的会话）时退回时间戳：
// unknown='strict' 保守认为还活着，宁可让用户重试也不重复启动；
// unknown='lenient' 则直接接管。
// probeHeld 来自系统单实例通道：true 表示通道被占（有人活着），
// false 表示通道已释放（进程已退出，锁文件只是残留）。
export function isLockValid(record, {
  now = 0, staleMs = DEFAULT_STALE_MS, isAlive, probeHeld, unknown = 'strict',
} = {}) {
  if (probeHeld === true) return true;
  // pid 缺失、非整数或非正数：记录本身不可信，锁无效
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) return false;
  if (probeHeld === false) return false; // 通道说没人持有，文件只是残留
  let alive;
  if (typeof isAlive === 'function') {
    try { alive = isAlive(record.pid); } catch { alive = undefined; }
  }
  if (alive === true) return true;  // 持有者还在，锁无论多旧都有效
  if (alive === false) return false; // 持有者已死，不必等超时
  if (unknown === 'lenient') return false;
  const at = Number.isFinite(record.at) ? record.at : -Infinity;
  return now - at < staleMs;
}

export function tryAcquire(existing, {
  now = 0, staleMs = DEFAULT_STALE_MS, pid = 1, isAlive, probeHeld, unknown = 'strict',
} = {}) {
  if (!existing && probeHeld !== true) {
    return { ok: true, owner: pid, tookOver: false, reason: 'no_lock' };
  }
  if (isLockValid(existing, { now, staleMs, isAlive, probeHeld, unknown })) {
    return { ok: false, holder: existing?.pid ?? null, reason: 'held' };
  }
  return {
    ok: true,
    owner: pid,
    tookOver: true,
    reason: takeoverReason(existing, { isAlive, probeHeld }),
  };
}

function takeoverReason(record, { isAlive, probeHeld }) {
  if (probeHeld === false) return 'channel_released';
  if (!record || !Number.isFinite(record.pid)) return 'corrupt';
  let alive;
  try { alive = isAlive?.(record.pid); } catch { alive = undefined; }
  if (alive === false) return 'holder_dead';
  return 'stale';
}

// ---------- 意图转交 ----------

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

// 一次「用户想打开」：args 是文件/协议参数，id 用于重放时去重。
export function makeIntent(args = [], { id, at = 0, kind = 'open' } = {}) {
  const list = Array.isArray(args) ? args : [];
  return {
    id: id ?? `${kind}:${at}:${list.join(' ')}`,
    kind,
    args: list,
    at,
  };
}

// 先启动实例的收件箱。窗口就绪之前收到意图要缓存，
// 就绪后按到达顺序处理；同一 id 重复送达只算一次。
export function createIntentInbox({ limit = INTENT_QUEUE_LIMIT, onActivate } = {}) {
  const queue = [];
  const seen = new Set();
  let ready = false;
  return {
    receive(msg) {
      if (!msg || typeof msg !== 'object') return { ok: false, reason: 'bad_intent' };
      const key = String(msg.id ?? `${msg.kind ?? 'open'}:${(msg.args ?? []).join(' ')}:${msg.at ?? 0}`);
      if (seen.has(key)) return { ok: true, duplicate: true, queued: queue.length };
      seen.add(key);
      if (ready && msg.kind === 'activate') {
        onActivate?.(msg);
        return { ok: true, activated: 'now' };
      }
      queue.push(msg);
      if (queue.length > limit) queue.shift(); // 不无限涨，旧意图先丢
      return { ok: true, queued: queue.length };
    },
    // 窗口可以显示了：先处理排队的意图，再执行排队的激活。
    markReady() {
      ready = true;
      const items = queue.splice(0, queue.length);
      let activated = 0;
      for (const it of items) {
        if (it.kind === 'activate') { activated++; onActivate?.(it); }
      }
      return { drained: items.length, activated };
    },
    get ready() { return ready; },
    get pending() { return queue.length; },
    has(id) { return seen.has(String(id)); },
  };
}

// 激活窗口：第二实例启动时要把第一实例的窗口拉到前台
export function activateAction(hasVisibleWindow) {
  return hasVisibleWindow ? 'focus' : 'restore_and_focus';
}

// 平台差异：Windows 的前台限制会让单纯 focus 失效，需要先置顶；
// macOS 隐藏的 app 要先让 dock 出现。
export function activationSteps(platform = 'linux', hasVisibleWindow = true) {
  const base = activateAction(hasVisibleWindow);
  if (platform === 'darwin') return ['dock.show', base];
  if (platform === 'win32') return [base, 'setAlwaysOnTop:true', 'focus', 'setAlwaysOnTop:false'];
  return [base];
}

// 系统通道的 second-instance / activate / open-url 都要先分清是
// 「已经有一个活实例」还是「崩溃后重启」。
export function classifyChannelEvent({ lockAcquired, event = null } = {}) {
  if (lockAcquired) return 'primary'; // 拿到通道：首个实例，崩溃后重启也走这里（系统已释放旧通道）
  if (event === 'activate') return 'activate'; // mac 点 dock、任务栏点图标
  return 'forward'; // second-instance / open-url：交给活着的实例
}

// 把意图和「把窗口拉前」一起送到持有者；返回送达情况，没送达由调用方重试而不是退出。
export function forwardIntent(transport, to, intent, { action = 'restore_and_focus' } = {}) {
  if (!transport || to == null) return { ok: false, intent: false, activate: false, reason: 'no_route' };
  const open = transport.send(to, { ...intent, kind: intent?.kind ?? 'open' });
  const activate = open?.ok
    ? transport.send(to, { id: `${intent.id}#activate`, kind: 'activate', at: intent.at ?? 0, args: [], action })
    : null;
  return {
    ok: !!open?.ok,
    intent: !!open?.ok,
    activate: !!activate?.ok,
    reason: open?.ok ? (activate?.ok ? 'forwarded' : 'activate_failed') : (open?.reason ?? 'send_failed'),
  };
}

export function createMemoryTransport() {
  const routes = new Map();
  return {
    register(pid, inbox) { routes.set(pid, inbox); },
    unregister(pid) { routes.delete(pid); },
    has(pid) { return routes.has(pid); },
    send(to, msg) {
      const inbox = routes.get(to);
      if (!inbox) return { ok: false, reason: 'no_route' };
      return inbox.receive(msg);
    },
  };
}

// ---------- 两种实现：文件锁 / 系统通道 ----------

export function createMemoryIO() {
  const files = new Map();
  return {
    read(p) { return files.has(p) ? files.get(p) : null; },
    // 模拟 link 语义：目标已存在时创建失败，保证只有一个赢家
    write(p, text) {
      if (files.has(p)) return false;
      files.set(p, text);
      return true;
    },
    // 只删我们判定为无效的那一份，避免把别人刚写好的新鲜锁删掉
    removeIf(p, expected) {
      if (!files.has(p)) return false;
      if (expected !== undefined && files.get(p) !== expected) return false;
      files.delete(p);
      return true;
    },
    exists(p) { return files.has(p); },
  };
}

export function createNodeIO() {
  let tmpSeq = 0;
  return {
    read(p) {
      try { return readFileSync(p, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    // 先在临时文件写满内容，再 link 到目标：目标出现时内容已经完整，
    // 且 link 的原子性保证并发创建只有一个成功。
    write(p, text) {
      mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.${++tmpSeq}.tmp`;
      writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
      try {
        linkSync(tmp, p);
      } catch (e) {
        if (e.code === 'EEXIST') return false;
        throw e;
      } finally {
        try { unlinkSync(tmp); } catch { /* 临时文件已尽力清理 */ }
      }
      return true;
    },
    removeIf(p, expected) {
      const cur = this.read(p);
      if (cur == null) return false;
      if (expected !== undefined && cur !== expected) return false;
      try { unlinkSync(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      return true;
    },
    exists(p) { return existsSync(p); },
  };
}

function readRecord(io, path) {
  try {
    const raw = io.read(path);
    return raw == null ? null : parseLock(raw);
  } catch {
    return null;
  }
}

// 文件锁后端：claim 是原子的「读锁 → 判活 → 原子创建」。
export function createFileBackend({
  configDir, pid = 1, now = Date.now, isAlive = pidIsAlive,
  staleMs = DEFAULT_STALE_MS, unknown = 'strict', platform = 'linux',
  io = createNodeIO(),
} = {}) {
  const clock = typeof now === 'function' ? now : () => now;
  const path = lockPath(configDir, { platform });
  let owned = false;
  return {
    kind: 'file',
    lockPath: path,
    claim(intent) {
      if (!path) return { ok: false, holder: null, reason: 'no_config_dir' };
      for (let attempt = 0; attempt < 3; attempt++) {
        const raw = (() => { try { return io.read(path); } catch { return null; } })();
        const rec = raw == null ? null : parseLock(raw);
        const verdict = tryAcquire(rec, { now: clock(), staleMs, pid, isAlive, unknown });
        if (!verdict.ok) return { ok: false, holder: verdict.holder, reason: verdict.reason };
        // 文件在但记录无效：只删我们刚才读到的那一份原文
        if (raw != null && verdict.tookOver) io.removeIf(path, raw);
        const wrote = io.write(path, serializeLock({ pid, at: clock(), id: intent?.id ?? null }));
        if (wrote) {
          owned = true;
          return { ok: true, tookOver: !!verdict.tookOver, reason: verdict.reason, lockPath: path };
        }
        // 竞争失败：别人刚创建。读它的锁，活着就把自己转交过去。
        const winner = readRecord(io, path);
        const recheck = tryAcquire(winner, { now: clock(), staleMs, pid, isAlive, unknown });
        if (!recheck.ok) return { ok: false, holder: winner?.pid ?? null, reason: 'held' };
        // 赢家也无效（写了一半/已死），重试
      }
      return { ok: false, holder: readRecord(io, path)?.pid ?? null, reason: 'race' };
    },
    release() {
      if (!owned) return false;
      const rec = readRecord(io, path);
      if (rec && rec.pid !== pid) {
        owned = false;
        return false; // 锁已经被别人接管，不能删
      }
      const raw = (() => { try { return io.read(path); } catch { return null; } })();
      if (raw != null) io.removeIf(path, raw);
      owned = false;
      return true;
    },
    read() { return readRecord(io, path); },
  };
}

// 系统单实例通道后端：互斥由系统保证，进程死亡即释放，不需要超时。
// requestLock(intent) 对应 Electron 的 app.requestSingleInstanceLock(additionalData)：
// 失败时老实例会收到 second-instance 事件，意图随事件一起过去。
export function createChannelBackend({ requestLock, releaseLock, describeHolder = () => null } = {}) {
  let owned = false;
  return {
    kind: 'channel',
    lockPath: null,
    claim(intent) {
      if (typeof requestLock !== 'function') return { ok: false, holder: null, route: 'channel', reason: 'no_channel' };
      let got;
      try { got = requestLock(intent); } catch { got = false; }
      if (!got) return { ok: false, holder: describeHolder(), route: 'channel', reason: 'held' };
      owned = true;
      return { ok: true, route: 'channel', tookOver: false, reason: 'acquired' };
    },
    release() {
      if (!owned) return false;
      try { releaseLock?.(); } finally { owned = false; }
      return true;
    },
  };
}

// ---------- 启动协调 ----------

export function createSingleInstance({
  backend, pid = 1, inbox = createIntentInbox(), transport = createMemoryTransport(),
  activation = 'restore_and_focus',
} = {}) {
  if (!backend || typeof backend.claim !== 'function') throw new Error('singleinstance: backend required');
  let role = null;
  let holder = null;
  return {
    get pid() { return pid; },
    get role() { return role; },
    get holder() { return holder; },
    get inbox() { return inbox; },
    get lockPath() { return backend.lockPath ?? null; },
    start(intent = makeIntent([])) {
      const claim = backend.claim(intent);
      if (claim.ok) {
        role = 'primary';
        // 先登记收件箱再返回，保证这个窗口还没出来时也能收到转交
        transport?.register?.(pid, inbox);
        return {
          role,
          owner: pid,
          lockPath: backend.lockPath ?? null,
          tookOver: !!claim.tookOver,
          reason: claim.reason ?? 'acquired',
        };
      }
      role = 'forward';
      holder = claim.holder ?? null;
      if (claim.route === 'channel') {
        // 系统通道失败即已转交：additionalData 会出现在老实例的 second-instance 里
        return {
          role, to: holder, delivered: true, via: 'channel', activation,
          retryAfterMs: 0, reason: 'channel_delivered',
        };
      }
      const sent = forwardIntent(transport, holder, intent, { action: activation });
      return {
        role,
        to: holder,
        delivered: sent.intent,
        activated: sent.activate,
        via: 'inbox',
        activation,
        // 没送达也不能退出：等一小会儿重试，否则用户看到的是两个都没反应
        retryAfterMs: sent.intent ? 0 : FORWARD_RETRY_MS,
        reason: sent.reason,
      };
    },
    release() { return backend.release(); },
  };
}

// ---------- 策略打分：可靠性 + 本平台成本 ----------
// 两个维度都按「越大越差成本、越大越好可靠性」记录，排序时可靠性优先、成本次之。
export const INSTANCE_STRATEGIES = Object.freeze({
  fileLock: Object.freeze({
    key: 'fileLock',
    reliability: 0.85,
    platformCost: 3,
    assurance: '文件锁 + 进程存活校验',
    costNotes: '各平台自己实现原子写、残留清理、pid 探测；崩溃后仍需兜底超时',
  }),
  systemChannel: Object.freeze({
    key: 'systemChannel',
    reliability: 0.95,
    platformCost: 1,
    assurance: '系统单实例通道，互斥与释放由系统保证',
    costNotes: '只需把 second-instance/activate 事件接到意图收件箱，并区分重启与重复启动',
  }),
});

export function rankStrategies(list = Object.values(INSTANCE_STRATEGIES)) {
  return [...list].sort((a, b) =>
    b.reliability - a.reliability ||
    a.platformCost - b.platformCost ||
    String(a.key).localeCompare(String(b.key)));
}

export function chooseStrategy(list = Object.values(INSTANCE_STRATEGIES)) {
  return rankStrategies(list)[0]?.key ?? null;
}

// ---------- 启动脚本重放 ----------
// 同一串启动操作重放两次，结果（实例数、每个进程的角色、转交、激活）必须逐字段相同。
// 所有时间来自脚本，不读系统时钟，所以重放是确定的。
export function simulateStartups(script = [], {
  configDir = '/home/u/.config/myapp', platform = 'linux', staleMs = DEFAULT_STALE_MS,
} = {}) {
  const io = createMemoryIO();
  const transport = createMemoryTransport();
  const procs = new Map();
  const primaries = [];
  const forwards = [];
  const log = [];
  let seq = 0;

  const isAlive = (pid) => {
    const p = procs.get(pid);
    return !!p && p.alive;
  };

  for (const op of script) {
    const at = op.at ?? 0;
    if (op.op === 'launch') {
      const pid = op.pid;
      const p = { pid, alive: true, visible: false, ready: false, activations: [] };
      p.inbox = createIntentInbox({
        onActivate: (msg) => p.activations.push({ at: msg.at ?? 0, action: msg.action ?? 'restore_and_focus' }),
      });
      procs.set(pid, p);
      const backend = createFileBackend({
        configDir: op.configDir ?? configDir,
        pid, io, platform, staleMs, isAlive,
        now: () => at,
      });
      const intent = makeIntent(op.args ?? [], { id: op.id ?? `intent-${++seq}`, at });
      const coord = createSingleInstance({ backend, pid, inbox: p.inbox, transport });
      p.backend = backend;
      const r = coord.start(intent);
      log.push({ at, pid, role: r.role, to: r.to ?? null, delivered: r.delivered ?? null });
      if (r.role === 'primary') {
        primaries.push(pid);
      } else {
        forwards.push({ pid, to: r.to ?? null, delivered: !!r.delivered, at });
      }
    } else if (op.op === 'exit') {
      const p = procs.get(op.pid);
      if (p) {
        p.backend.release();
        p.alive = false;
        p.visible = false;
        transport.unregister(op.pid);
      }
      log.push({ at, pid: op.pid, op: 'exit' });
    } else if (op.op === 'kill') {
      // 任务管理器结束进程：锁文件残留，进程立刻不可见
      const p = procs.get(op.pid);
      if (p) {
        p.alive = false;
        p.visible = false;
        transport.unregister(op.pid);
      }
      log.push({ at, pid: op.pid, op: 'kill', residue: true });
    } else if (op.op === 'ready') {
      const p = procs.get(op.pid);
      if (p) {
        p.ready = true;
        p.visible = true;
        p.marked = p.inbox.markReady();
      }
      log.push({ at, pid: op.pid, op: 'ready', drained: p?.marked?.drained ?? 0, activated: p?.marked?.activated ?? 0 });
    } else if (op.op === 'hide') {
      const p = procs.get(op.pid);
      if (p) p.visible = false;
      log.push({ at, pid: op.pid, op: 'hide' });
    }
  }

  const activations = [];
  for (const p of procs.values()) for (const a of p.activations) activations.push({ pid: p.pid, ...a });

  return {
    instances: primaries.filter((pid) => isAlive(pid)).length,
    primaries: [...primaries], // 历史上拿过锁的进程（含已退出的）
    livePrimaries: primaries.filter((pid) => isAlive(pid)),
    forwarded: forwards.length,
    forwards,
    activations,
    log,
  };
}
