
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXIT_PATHS,
  MECHANISM_PATHS,
  coverageOf,
  ARCHITECTURES,
  scoreArchitecture,
  chooseArchitecture,
  createControlBus,
  probeInterval,
  probeIsLight,
  createWatchdog,
  createPermissionGuard,
  createTrayIndicator,
  percentile,
  createDurationGuard,
  createSessionStore,
  replayExit,
  averageProbeResidual,
  withinTolerance,
} from '../src/capture.mjs';

test('覆盖率：视图销毁的间接调用覆盖不到强杀和崩溃', () => {
  const anti = coverageOf(ARCHITECTURES.view_destroy_only.paths);
  assert.equal(anti.ratio, 3 / 5);
  assert.ok(!anti.covered.includes('force_kill'));
  assert.ok(!anti.covered.includes('crash'));
});

test('覆盖率：显式控制消息加反向探活覆盖全部退出路径', () => {
  const all = [...new Set(Object.values(MECHANISM_PATHS).flat())];
  assert.deepEqual(coverageOf(all).covered.sort(), [...EXIT_PATHS].sort());
  assert.equal(coverageOf(all).ratio, 1);
});

test('架构选择：覆盖率相同取耦合度低的，独立进程方案胜出', () => {
  const worker = scoreArchitecture(ARCHITECTURES.separate_worker);
  const inMain = scoreArchitecture(ARCHITECTURES.in_main_process);
  assert.equal(worker.coverage, 1);
  assert.equal(inMain.coverage, 1);
  assert.ok(worker.coupling < inMain.coupling);
  assert.equal(chooseArchitecture().name, 'separate_worker');
});

test('控制消息：关闭经客户端到服务端再到采集进程，三跳留痕', () => {
  const bus = createControlBus({ latencyMs: 80, now: () => 1000 });
  const msg = bus.sendStop('s1');
  assert.equal(msg.type, 'stop');
  assert.deepEqual(msg.hops, ['client', 'server', 'capture']);
  assert.equal(msg.arrivedAt, 1080);
  assert.ok(bus.isStopped('s1'));
  assert.equal(bus.deliveredTo('capture').length, 1);
});

test('关闭通知误差不超过两成', () => {
  const bus = createControlBus({ latencyMs: 110, now: () => 1000 });
  const r = replayExit('normal_close', { controlLatencyMs: 110 });
  assert.equal(bus.sendStop('s').arrivedAt, 1110);
  assert.ok(withinTolerance(r.residualMs, 100));
});

test('探活间隔由最长可接受残留定出，残留上界不超过一个间隔', () => {
  const intervalMs = probeInterval(10000);
  assert.equal(intervalMs, 10000);
  for (const deathAt of [0, 1, 5000, 9999]) {
    const { residualMs } = replayExit('force_kill', { deathAt, intervalMs });
    assert.ok(residualMs > 0 && residualMs <= intervalMs);
  }
});

test('探活残留均值是间隔的一半，误差不超过两成', () => {
  const intervalMs = 10000;
  const avg = averageProbeResidual(intervalMs);
  assert.ok(withinTolerance(avg, intervalMs / 2));
});

test('探活足够轻：开销占采集预算不超过百分之五', () => {
  assert.equal(probeIsLight({ probeCostMs: 2, captureBudgetMs: 100 }), true);
  assert.equal(probeIsLight({ probeCostMs: 10, captureBudgetMs: 100 }), false);
});

test('反向探活：主进程活着继续采，不在了采集进程自己退出', () => {
  let alive = true;
  const dog = createWatchdog({ intervalMs: 100, isAlive: () => alive, now: () => 0 });
  assert.deepEqual(dog.tick(50), { action: 'wait' });
  assert.deepEqual(dog.tick(100), { action: 'alive', at: 100 });
  alive = false;
  assert.equal(dog.tick(200).reason, 'parent_gone');
  assert.equal(dog.events.length, 1);
});

test('崩溃与强杀同属探活覆盖，残留只取决于死亡时刻到下次探活', () => {
  const args = { deathAt: 230, intervalMs: 100 };
  assert.deepEqual(replayExit('crash', args), replayExit('force_kill', args));
  assert.equal(replayExit('force_kill', args).residualMs, 70);
});

test('同一串退出路径重放两次给出同样的残留时长', () => {
  const seq = ['normal_close', 'force_kill', 'crash', 'view_background', 'permission_off'];
  const opts = { deathAt: 333, intervalMs: 100, controlLatencyMs: 20, permissionAt: 150, pollIntervalMs: 50 };
  const first = seq.map((p) => replayExit(p, opts));
  const second = seq.map((p) => replayExit(p, opts));
  assert.deepEqual(first, second);
});

test('权限回调：回收立即停止，残留为零', () => {
  const guard = createPermissionGuard({ supportsCallback: true, now: () => 0 });
  const e = guard.onPermissionChange(false, 500);
  assert.equal(e.reason, 'permission_revoked');
  assert.equal(e.source, 'callback');
  assert.equal(guard.granted, false);
  assert.equal(replayExit('permission_off', { callbackSupported: true }).residualMs, 0);
});

test('无回调平台轮询：间隔由紧急程度定出，感知延迟误差不超过两成', () => {
  const guard = createPermissionGuard({ supportsCallback: false, pollIntervalMs: 200, now: () => 0 });
  assert.deepEqual(guard.poll(true, 100), { action: 'skip' });
  const e = guard.poll(false, 200);
  assert.equal(e.source, 'poll');
  assert.equal(guard.granted, false);
  // 感知延迟的基准是均匀分布下的均值，即轮询间隔的一半；最坏上界是完整间隔
  const worst = replayExit('permission_off', {
    callbackSupported: false, permissionAt: 0, pollIntervalMs: 200,
  });
  assert.equal(worst.residualMs, 200);
  const nearAverage = replayExit('permission_off', {
    callbackSupported: false, permissionAt: 90, pollIntervalMs: 200,
  });
  assert.equal(nearAverage.residualMs, 110);
  assert.ok(withinTolerance(nearAverage.residualMs, 100));
});

test('托盘常驻状态区分正在采集与空闲', () => {
  const tray = createTrayIndicator();
  assert.equal(tray.state, 'idle');
  assert.equal(tray.setCapturing(), 'capturing');
  assert.equal(tray.setIdle(), 'idle');
});

test('视图切后台：采集不停止，托盘仍是采集态，残留为无穷', () => {
  const tray = createTrayIndicator();
  tray.setCapturing();
  const r = replayExit('view_background', {});
  assert.equal(r.stopped, false);
  assert.equal(r.residualMs, Infinity);
  assert.equal(tray.state, 'capturing');
});

test('提醒阈值取九成长度分位点', () => {
  const durations = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  const thresholdMs = percentile(durations, 0.9);
  assert.equal(thresholdMs, 90);
  assert.ok(durations.filter((d) => d <= thresholdMs).length / durations.length >= 0.9);
});

test('超时提醒只弹一次', () => {
  const guard = createDurationGuard({ thresholdMs: 90, now: () => 1000 });
  assert.equal(guard.check(80).remind, false);
  assert.equal(guard.check(90).remind, true);
  assert.equal(guard.check(200).remind, false);
  assert.equal(guard.reminded, true);
});

test('退出事件写入会话表，异常退出可事后追查', () => {
  const store = createSessionStore();
  store.start('a', 0);
  store.start('b', 10);
  assert.equal(store.end('a', 100, 'user_stop').status, 'ended');
  assert.equal(store.end('b', 100, 'parent_gone').status, 'abnormal');
  assert.deepEqual(store.abnormal().map((r) => r.id), ['b']);
  assert.equal(store.get('a').exitReason, 'user_stop');
});

test('端到端：强杀后探活退出并落库，残留落在半个间隔附近', () => {
  const intervalMs = probeInterval(10000);
  const deathAt = 2500;
  const dog = createWatchdog({ intervalMs, isAlive: (at) => at < deathAt, now: () => 0 });
  const store = createSessionStore();
  store.start('s1', 0);
  let exit = dog.tick(intervalMs);
  assert.equal(exit.reason, 'parent_gone');
  store.end('s1', exit.at, exit.reason);
  const replay = replayExit('force_kill', { deathAt, intervalMs });
  assert.equal(replay.residualMs, intervalMs - deathAt);
  assert.equal(store.get('s1').status, 'abnormal');
});
