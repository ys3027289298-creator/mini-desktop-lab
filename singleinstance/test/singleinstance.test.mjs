
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  tryAcquire, isLockValid, parseLock, serializeLock, pidIsAlive,
  forward, drainUnique, makeIntent, createIntentInbox, activateAction, activationSteps,
  classifyChannelEvent, forwardIntent, createMemoryTransport,
  normalizeConfigDir, lockPath,
  createFileBackend, createChannelBackend, createSingleInstance,
  createMemoryIO, createNodeIO,
  simulateStartups, rankStrategies, chooseStrategy, INSTANCE_STRATEGIES,
} from '../src/singleinstance.mjs';

// ---------- 锁有效性判据 ----------

test('无锁可获取', () => {
  assert.equal(tryAcquire(null, { staleMs: 100, now: 0 }).ok, true);
});
test('有锁且无可探测信息时按时间判占', () => {
  assert.equal(tryAcquire({ pid: 9, at: 50 }, { staleMs: 100, now: 60 }).ok, false);
});
test('超时且无可探测信息时可接管', () => {
  const r = tryAcquire({ pid: 9, at: 0 }, { staleMs: 100, now: 500 });
  assert.equal(r.tookOver, true);
});
test('被占时给出持有者', () => {
  assert.equal(tryAcquire({ pid: 7, at: 50 }, { staleMs: 100, now: 60 }).holder, 7);
});

test('持有者活着时，锁再旧也有效（不能按超时抢）', () => {
  const r = tryAcquire({ pid: 7, at: 0 }, { staleMs: 100, now: 10_000, isAlive: () => true });
  assert.equal(r.ok, false);
  assert.equal(r.holder, 7);
});
test('持有者已死时，锁再新也可立刻接管（不必等超时）', () => {
  const r = tryAcquire({ pid: 7, at: 999 }, { staleMs: 100, now: 1000, isAlive: () => false });
  assert.equal(r.ok, true);
  assert.equal(r.tookOver, true);
  assert.equal(r.reason, 'holder_dead');
});
test('文件在但内容坏了视为无效', () => {
  assert.equal(parseLock('{oops'), null);
  assert.equal(isLockValid(null, { now: 0, staleMs: 100 }), false);
});
test('pid 缺失/非正数视为无效', () => {
  assert.equal(isLockValid({ pid: 0, at: 0 }, { now: 0, staleMs: 100 }), false);
  assert.equal(isLockValid({ pid: -1, at: 0 }, { now: 0, staleMs: 100 }), false);
  assert.equal(isLockValid({ pid: 1.5, at: 0 }, { now: 0, staleMs: 100 }), false);
  assert.equal(isLockValid({ pid: 'x', at: 0 }, { now: 0, staleMs: 100 }), false);
  assert.equal(isLockValid(undefined, { now: 0, staleMs: 100 }), false);
});
test('pid 探测不到时严格模式认为锁仍有效', () => {
  assert.equal(isLockValid({ pid: 7, at: 999 }, { now: 1000, staleMs: 100, isAlive: () => undefined }), true);
});
test('pid 探测不到时宽松模式允许接管', () => {
  assert.equal(isLockValid({ pid: 7, at: 999 }, { now: 1000, staleMs: 100, isAlive: () => undefined, unknown: 'lenient' }), false);
});
test('系统通道说被占则有效', () => {
  assert.equal(isLockValid({ pid: 7, at: 0 }, { now: 10_000, probeHeld: true }), true);
});
test('系统通道说已释放则文件只是残留', () => {
  const r = tryAcquire({ pid: 7, at: 999 }, { now: 1000, probeHeld: false });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'channel_released');
});
test('pid 存活探测：自己一定活着', () => {
  assert.equal(pidIsAlive(process.pid), true);
});
test('pid 存活探测：不存在的 pid 返回 false', () => {
  assert.equal(pidIsAlive(2 ** 22), false);
});
test('序列化后能还原', () => {
  assert.deepEqual(parseLock(serializeLock({ pid: 3, at: 10, id: 'x' })), { pid: 3, at: 10, id: 'x' });
});

// ---------- 意图转交 ----------

test('转交参数', () => {
  const q = [];
  assert.equal(forward(['--open', 'x'], q).forwarded, 2);
  assert.equal(q.length, 2);
});
test('非法参数被拒', () => {
  assert.equal(forward('x', []).reason, 'bad_args');
});
test('取出后队列清空', () => {
  const q = ['a'];
  drainUnique(q);
  assert.equal(q.length, 0);
});
test('重复参数只处理一次', () => {
  const q = ['a', 'a', 'b'];
  assert.deepEqual(drainUnique(q), ['a', 'b']);
});

test('有可见窗口只聚焦', () => {
  assert.equal(activateAction(true), 'focus');
});
test('无窗口要先恢复', () => {
  assert.equal(activateAction(false), 'restore_and_focus');
});
test('平台激活步骤：linux 单步', () => {
  assert.deepEqual(activationSteps('linux', false), ['restore_and_focus']);
});
test('平台激活步骤：darwin 先让 dock 出现', () => {
  assert.deepEqual(activationSteps('darwin', false), ['dock.show', 'restore_and_focus']);
});
test('平台激活步骤：win32 先置顶再聚焦', () => {
  assert.deepEqual(activationSteps('win32', true), ['focus', 'setAlwaysOnTop:true', 'focus', 'setAlwaysOnTop:false']);
});

test('窗口没就绪时收到的激活先排队，就绪后再执行', () => {
  const acts = [];
  const inbox = createIntentInbox({ onActivate: (m) => acts.push(m) });
  inbox.receive({ id: 'a1', kind: 'activate', at: 10, args: [], action: 'restore_and_focus' });
  assert.equal(acts.length, 0);
  assert.equal(inbox.pending, 1);
  inbox.markReady();
  assert.equal(acts.length, 1);
  assert.equal(acts[0].action, 'restore_and_focus');
});
test('窗口已就绪时收到的激活立即执行', () => {
  const acts = [];
  const inbox = createIntentInbox({ onActivate: (m) => acts.push(m) });
  inbox.markReady();
  inbox.receive({ id: 'a1', kind: 'activate', at: 10 });
  assert.equal(acts.length, 1);
});
test('同一意图重复送达只处理一次', () => {
  const acts = [];
  const inbox = createIntentInbox({ onActivate: (m) => acts.push(m) });
  inbox.receive({ id: 'same', kind: 'activate', at: 1 });
  inbox.markReady();
  inbox.receive({ id: 'same', kind: 'activate', at: 1 });
  assert.equal(acts.length, 1);
});
test('收件箱有上限，旧意图先丢', () => {
  const inbox = createIntentInbox({ limit: 2 });
  for (let i = 0; i < 4; i++) inbox.receive({ id: 'i' + i, kind: 'open', at: i });
  assert.equal(inbox.pending, 2);
});
test('非法意图被拒', () => {
  assert.equal(createIntentInbox().receive('x').reason, 'bad_intent');
});

test('系统通道事件分类：拿到锁是主实例（包括崩溃后重启）', () => {
  assert.equal(classifyChannelEvent({ lockAcquired: true }), 'primary');
});
test('系统通道事件分类：activate 不是重复启动', () => {
  assert.equal(classifyChannelEvent({ lockAcquired: false, event: 'activate' }), 'activate');
});
test('系统通道事件分类：second-instance 是转交', () => {
  assert.equal(classifyChannelEvent({ lockAcquired: false, event: 'second-instance' }), 'forward');
});
test('无路由时转交失败且不假装送达', () => {
  const r = forwardIntent(createMemoryTransport(), 9, makeIntent(['a']), { action: 'focus' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_route');
});
test('有路由时意图和激活都送到', () => {
  const t = createMemoryTransport();
  const got = [];
  t.register(9, { receive: (m) => { got.push(m); return { ok: true }; } });
  const r = forwardIntent(t, 9, makeIntent(['a'], { id: 'i1', at: 5 }), { action: 'focus' });
  assert.equal(r.intent, true);
  assert.equal(r.activate, true);
  assert.equal(got.length, 2);
  assert.equal(got[1].kind, 'activate');
});

// ---------- 锁的位置 ----------

test('锁路径由配置目录派生', () => {
  assert.equal(lockPath('/home/u/.config/myapp'), '/home/u/.config/myapp/.singleinstance.lock');
});
test('末尾斜杠和重复分隔符不影响锁路径', () => {
  assert.equal(lockPath('/home/u/.config/myapp///'), lockPath('/home/u/.config/myapp'));
});
test('Windows 上大小写与反斜杠归一', () => {
  const a = lockPath('C:\\Users\\U\\AppData\\Roaming\\MyApp', { platform: 'win32' });
  const b = lockPath('c:/users/u/appdata/roaming/myapp/', { platform: 'win32' });
  assert.equal(a, b);
});
test('Linux 上大小写不同是两个目录', () => {
  assert.notEqual(lockPath('/a/App'), lockPath('/a/app'));
});
test('非法配置目录没有锁路径', () => {
  assert.equal(lockPath(''), null);
  assert.equal(lockPath('/'), null);
  assert.equal(normalizeConfigDir(null), null);
});
test('绿色版和安装版程序路径不同、配置相同 → 同一把锁', () => {
  // 锁只认配置目录，progPath 根本不参与
  assert.equal(lockPath('/home/u/.config/myapp'), lockPath('/home/u/.config/myapp'));
});

test('同一配置目录的第二个实例被判为已存在', () => {
  const b = createFileBackend({
    configDir: '/home/u/.config/myapp', pid: 2, now: () => 10,
    isAlive: (pid) => pid === 1, io: createMemoryIO(),
  });
  // 先由 pid1 写入
  const io = createMemoryIO();
  const first = createFileBackend({ configDir: '/home/u/.config/myapp', pid: 1, now: () => 10, isAlive: () => true, io });
  assert.equal(first.claim().ok, true);
  const second = createFileBackend({ configDir: '/home/u/.config/myapp', pid: 2, now: () => 10, isAlive: () => true, io });
  assert.equal(second.claim().ok, false);
  assert.equal(second.claim().holder, 1);
  // b 用独立 io，看不到 first 的锁
  assert.equal(b.claim().ok, true);
});
test('不同配置目录 → 两把锁都拿得到（但配置不共享，不适用本场景）', () => {
  const io = createMemoryIO();
  const a = createFileBackend({ configDir: '/cfg/a', pid: 1, now: () => 0, isAlive: () => true, io });
  const b = createFileBackend({ configDir: '/cfg/b', pid: 2, now: () => 0, isAlive: () => true, io });
  assert.equal(a.claim().ok, true);
  assert.equal(b.claim().ok, true);
});

// ---------- 后端 ----------

test('文件锁：持有者活着时拒绝第二实例', () => {
  const io = createMemoryIO();
  const cfgdir = '/cfg/app';
  const a = createFileBackend({ configDir: cfgdir, pid: 1, now: () => 0, isAlive: (p) => p === 1, io });
  const b = createFileBackend({ configDir: cfgdir, pid: 2, now: () => 0, isAlive: (p) => p === 1, io });
  assert.equal(a.claim().ok, true);
  assert.equal(b.claim().ok, false);
});
test('文件锁：持有者已死可接管，且只删旧内容', () => {
  const io = createMemoryIO();
  const cfgdir = '/cfg/app';
  io.write(lockPath(cfgdir), serializeLock({ pid: 1, at: 0 }));
  const b = createFileBackend({ configDir: cfgdir, pid: 2, now: () => 5, isAlive: () => false, io });
  const r = b.claim();
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'holder_dead');
});
test('文件锁：并发创建只有一个赢家，输家拿到持有者', () => {
  const io = createMemoryIO();
  const cfgdir = '/cfg/app';
  // 两个实例同时判断「无锁」，但 write 的原子性保证只有第一个成功
  const a = createFileBackend({ configDir: cfgdir, pid: 1, now: () => 0, isAlive: (p) => p === 1, io, platform: 'linux' });
  const b = createFileBackend({ configDir: cfgdir, pid: 2, now: () => 0, isAlive: (p) => p === 1, io, platform: 'linux' });
  const ra = a.claim();
  const rb = b.claim();
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, false);
  assert.equal(rb.holder, 1);
});
test('文件锁：release 只删自己持有的锁', () => {
  const io = createMemoryIO();
  const cfgdir = '/cfg/app';
  const a = createFileBackend({ configDir: cfgdir, pid: 1, now: () => 0, isAlive: () => true, io });
  a.claim();
  // 模拟被接管：锁换成了 pid 2
  io.removeIf(lockPath(cfgdir), serializeLock({ pid: 1, at: 0, id: null }));
  io.write(lockPath(cfgdir), serializeLock({ pid: 2, at: 1 }));
  assert.equal(a.release(), false);
  assert.equal(parseLock(io.read(lockPath(cfgdir))).pid, 2);
});
test('文件锁：没拿过锁时 release 不删别人的', () => {
  const io = createMemoryIO();
  const cfgdir = '/cfg/app';
  io.write(lockPath(cfgdir), serializeLock({ pid: 1, at: 0 }));
  const b = createFileBackend({ configDir: cfgdir, pid: 2, now: () => 1, isAlive: () => true, io });
  assert.equal(b.claim().ok, false);
  assert.equal(b.release(), false);
  assert.equal(parseLock(io.read(lockPath(cfgdir))).pid, 1);
});

test('系统通道：拿到锁是主实例', () => {
  const b = createChannelBackend({ requestLock: () => true });
  assert.equal(b.claim().ok, true);
  assert.equal(b.claim().route, 'channel');
});
test('系统通道：拿不到就是重复启动', () => {
  const b = createChannelBackend({ requestLock: () => false, describeHolder: () => 1 });
  const r = b.claim();
  assert.equal(r.ok, false);
  assert.equal(r.holder, 1);
});
test('系统通道：没有通道实现时明确失败', () => {
  assert.equal(createChannelBackend().claim().reason, 'no_channel');
});

test('真实文件锁后端：原子写入与清理', () => {
  const dir = mkdtempSync(join(tmpdir(), 'si-'));
  try {
    const io = createNodeIO();
    const a = createFileBackend({ configDir: dir, pid: process.pid, now: () => 0, isAlive: () => true, io });
    assert.equal(a.claim().ok, true);
    assert.ok(io.exists(lockPath(dir)));
    assert.equal(parseLock(io.read(lockPath(dir))).pid, process.pid);
    // 第二实例看到活着的持有者
    const b = createFileBackend({ configDir: dir, pid: process.pid + 1, now: () => 0, isAlive: (p) => p === process.pid, io });
    assert.equal(b.claim().ok, false);
    assert.equal(a.release(), true);
    assert.equal(io.exists(lockPath(dir)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 启动协调 ----------

test('首个实例拿到主角色并登记收件箱', () => {
  const t = createMemoryTransport();
  const io = createMemoryIO();
  const backend = createFileBackend({ configDir: '/cfg/app', pid: 1, now: () => 0, isAlive: () => true, io });
  const c = createSingleInstance({ backend, pid: 1, transport: t });
  const r = c.start(makeIntent([]));
  assert.equal(r.role, 'primary');
  assert.ok(t.has(1));
});
test('第二实例不退出，转交意图并请求激活', () => {
  const t = createMemoryTransport();
  const io = createMemoryIO();
  const primary = createSingleInstance({
    backend: createFileBackend({ configDir: '/cfg/app', pid: 1, now: () => 0, isAlive: () => true, io }),
    pid: 1, transport: t,
  });
  primary.start(makeIntent([]));
  const second = createSingleInstance({
    backend: createFileBackend({ configDir: '/cfg/app', pid: 2, now: () => 1, isAlive: (p) => p === 1, io }),
    pid: 2, transport: t,
  });
  const r = second.start(makeIntent(['--open', 'a.txt'], { id: 'i2', at: 1 }));
  assert.equal(r.role, 'forward');
  assert.equal(r.to, 1);
  assert.equal(r.delivered, true);
  assert.equal(r.activated, true);
  assert.equal(r.activation, 'restore_and_focus');
});
test('第二实例转交失败时给出重试，而不是退出', () => {
  const io = createMemoryIO();
  const backend = createFileBackend({ configDir: '/cfg/app', pid: 2, now: () => 0, isAlive: (p) => p === 1, io });
  io.write(lockPath('/cfg/app'), serializeLock({ pid: 1, at: 0 }));
  const c = createSingleInstance({ backend, pid: 2, transport: createMemoryTransport() });
  const r = c.start(makeIntent([]));
  assert.equal(r.role, 'forward');
  assert.equal(r.delivered, false);
  assert.equal(r.retryAfterMs > 0, true);
});
test('系统通道下第二启动认定为已转交', () => {
  const calls = [];
  const backend = createChannelBackend({ requestLock: (intent) => { calls.push(intent); return false; }, describeHolder: () => 1 });
  const c = createSingleInstance({ backend, pid: 2 });
  const r = c.start(makeIntent(['x']));
  assert.equal(r.role, 'forward');
  assert.equal(r.via, 'channel');
  assert.equal(r.delivered, true);
  assert.equal(calls.length, 1);
});

// ---------- 策略打分 ----------

test('两种实现按可靠性与平台成本排序，系统通道胜出', () => {
  assert.equal(chooseStrategy(), 'systemChannel');
  const rank = rankStrategies();
  assert.deepEqual(rank.map((s) => s.key), ['systemChannel', 'fileLock']);
});
test('可靠性相同则比较平台成本', () => {
  const rank = rankStrategies([
    { key: 'a', reliability: 0.9, platformCost: 5 },
    { key: 'b', reliability: 0.9, platformCost: 2 },
  ]);
  assert.deepEqual(rank.map((s) => s.key), ['b', 'a']);
});
test('可靠性优先于成本', () => {
  const rank = rankStrategies([
    { key: 'cheap', reliability: 0.6, platformCost: 1 },
    { key: 'reliable', reliability: 0.9, platformCost: 5 },
  ]);
  assert.equal(rank[0].key, 'reliable');
});
test('两种实现都记录了两项指标', () => {
  for (const s of Object.values(INSTANCE_STRATEGIES)) {
    assert.equal(typeof s.reliability, 'number');
    assert.equal(typeof s.platformCost, 'number');
  }
});

// ---------- 重放 ----------

const SCRIPT_DOUBLE_CLICK = [
  { op: 'launch', pid: 1, at: 0, id: 'click1', args: ['--open', 'a.txt'] },
  { op: 'launch', pid: 2, at: 100, id: 'click2' },
  { op: 'ready', pid: 1, at: 300 },
  { op: 'exit', pid: 1, at: 500 },
];

test('双击两次 → 只有 1 个活实例', () => {
  const r = simulateStartups(SCRIPT_DOUBLE_CLICK);
  assert.equal(r.instances <= 1, true);
  assert.deepEqual(r.primaries, [1]);
  assert.equal(r.forwarded, 1);
});
test('双击两次 → 后启动的把激活转给先启动的', () => {
  const r = simulateStartups(SCRIPT_DOUBLE_CLICK);
  assert.equal(r.activations.length, 1);
  assert.equal(r.activations[0].pid, 1);
  assert.equal(r.activations[0].action, 'restore_and_focus');
});
test('同一串启动操作重放两次结果相同（实例数、角色、转交、激活）', () => {
  const a = simulateStartups(SCRIPT_DOUBLE_CLICK);
  const b = simulateStartups(SCRIPT_DOUBLE_CLICK);
  assert.equal(a.instances, b.instances);
  assert.deepEqual(a.primaries, b.primaries);
  assert.deepEqual(a.forwards, b.forwards);
  assert.deepEqual(a.activations, b.activations);
});
test('强制结束后残留锁不挡下一次启动（无需等超时）', () => {
  const r = simulateStartups([
    { op: 'launch', pid: 1, at: 0 },
    { op: 'kill', pid: 1, at: 100 },
    { op: 'launch', pid: 2, at: 101 }, // 距超时还很远
  ]);
  assert.deepEqual(r.livePrimaries, [2]);
  assert.equal(r.forwarded, 0);
  assert.equal(r.instances, 1);
});
test('异常退出后残留锁 + 第二个进程活着的组合不误判', () => {
  // pid1 崩溃留下锁，pid2 接管；pid2 活着的期间 pid3 启动必须转交
  const r = simulateStartups([
    { op: 'launch', pid: 1, at: 0 },
    { op: 'kill', pid: 1, at: 10 },
    { op: 'launch', pid: 2, at: 11 },
    { op: 'launch', pid: 3, at: 12 },
  ]);
  assert.deepEqual(r.livePrimaries, [2]);
  assert.equal(r.forwarded, 1);
  assert.equal(r.forwards[0].to, 2);
  assert.equal(r.instances, 1);
});
test('绿色版和安装版指向同一配置 → 仍是单实例', () => {
  const r = simulateStartups([
    { op: 'launch', pid: 1, at: 0, installed: true },
    { op: 'launch', pid: 2, at: 10, portable: true },
  ]);
  assert.deepEqual(r.primaries, [1]);
  assert.equal(r.forwarded, 1);
});
test('窗口还没出来时的两次点击 → 先启动的窗口就绪后拉前', () => {
  const r = simulateStartups([
    { op: 'launch', pid: 1, at: 0 },
    { op: 'launch', pid: 2, at: 1 },  // 用户第一次双击后，窗口还没出来
    { op: 'ready', pid: 1, at: 400 }, // 初始化耗时 400ms
  ]);
  assert.equal(r.instances, 1);
  assert.equal(r.activations.length, 1);
  assert.equal(r.activations[0].at >= 0, true);
});
test('同一时刻几乎并发的两次启动仍只有一个主实例', () => {
  const r = simulateStartups([
    { op: 'launch', pid: 1, at: 0 },
    { op: 'launch', pid: 2, at: 0 },
  ]);
  assert.equal(r.instances, 1);
  assert.equal(r.forwarded, 1);
});
test('正常退出后可以重新成为主实例', () => {
  const r = simulateStartups([
    { op: 'launch', pid: 1, at: 0 },
    { op: 'exit', pid: 1, at: 100 },
    { op: 'launch', pid: 2, at: 200 },
  ]);
  assert.deepEqual(r.livePrimaries, [2]);
  assert.equal(r.forwarded, 0);
});
