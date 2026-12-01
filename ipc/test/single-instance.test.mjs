
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startPrimary,
  forwardToPrimary,
  runSingleInstance,
  defaultChannelPath,
  tempChannelPath,
} from '../src/single-instance.mjs';

test('主实例收到 argv 并回 ack', async () => {
  const p = tempChannelPath();
  const received = [];
  const primary = await startPrimary({
    channelPath: p,
    onForward: (msg) => { received.push(msg); return { received: true }; },
  });
  after(() => primary.close());

  const ack = await forwardToPrimary(p, { argv: ['--open', 'a.txt'] });
  assert.equal(ack.ok, true);
  assert.equal(ack.received, true);
  assert.deepEqual(received[0].argv, ['--open', 'a.txt']);
  assert.equal(received[0].type, 'forward');
});

test('runSingleInstance：首个成为主，第二个转发后是 secondary', async () => {
  const p = tempChannelPath();
  const got = [];
  const first = await runSingleInstance({
    appName: 'unit-test-app',
    channelPath: p,
    argv: ['first'],
    onForward: (m) => got.push(m.argv),
  });
  assert.equal(first.role, 'primary');
  after(() => first.primary.close());

  const second = await runSingleInstance({
    channelPath: p,
    argv: ['second', '--flag'],
    onForward: () => {},
  });
  assert.equal(second.role, 'secondary');
  assert.equal(second.ack.ok, true);
  // 首启自己的 argv 不经过转发；第二次的参数到达主实例
  assert.deepEqual(got, [['second', '--flag']]);
});

test('没有主实例时 forward 返回 no_primary', async () => {
  const p = tempChannelPath();
  const ack = await forwardToPrimary(p, { argv: ['x'] }, { timeoutMs: 300 });
  assert.equal(ack.ok, false);
  assert.equal(ack.reason, 'no_primary');
});

test('崩溃残留的 socket 路径会被清理并正常监听', async () => {
  const p = tempChannelPath();
  // 造一个普通文件冒充残留 socket 文件（无监听者）
  const { writeFile } = await import('node:fs/promises');
  await writeFile(p, 'stale');
  const primary = await startPrimary({ channelPath: p, onForward: () => ({ ok: true }) });
  assert.equal(primary.started, true);
  after(() => primary.close());
  const ack = await forwardToPrimary(p, { argv: ['after-cleanup'] });
  assert.equal(ack.ok, true);
});

test('非法消息不会击垮服务，后续消息仍正常', async () => {
  const p = tempChannelPath();
  const received = [];
  const primary = await startPrimary({
    channelPath: p,
    onForward: (m) => { received.push(m); },
  });
  after(() => primary.close());

  const net = await import('node:net');
  await new Promise((resolve) => {
    const s = net.connect(p, () => {
      s.write('not-json\n');
      s.write(JSON.stringify({ type: 'forward', argv: ['ok'] }) + '\n');
      let buf = '';
      s.on('data', (d) => {
        buf += d.toString();
        if (buf.split('\n').filter(Boolean).length >= 2) { s.end(); resolve(); }
      });
    });
    s.on('error', resolve);
  });
  // 给服务端一点时间派发
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(received.map((m) => m.argv), [['ok']]);
});

test('多个并发第二实例都能送达', async () => {
  const p = tempChannelPath();
  const got = [];
  const primary = await startPrimary({ channelPath: p, onForward: (m) => got.push(m.argv[0]) });
  after(() => primary.close());
  const acks = await Promise.all(
    ['a', 'b', 'c', 'd'].map((a) => forwardToPrimary(p, { argv: [a] })),
  );
  assert.ok(acks.every((a) => a.ok));
  assert.deepEqual([...got].sort(), ['a', 'b', 'c', 'd']);
});

test('defaultChannelPath 在 POSIX 下是 .sock 路径且按 app 名稳定', () => {
  const p1 = defaultChannelPath('My App');
  const p2 = defaultChannelPath('My App');
  assert.equal(p1, p2);
  assert.ok(p1.endsWith('.sock'));
  assert.ok(!/\s/.test(p1));
});

test('两个实例同时首启：一个成为主，另一个竞争失败后转发成功', async () => {
  const p = tempChannelPath('race');
  const got = [];
  const results = await Promise.all([
    runSingleInstance({ channelPath: p, argv: ['racer-A'], onForward: (m) => got.push(m.argv[0]) }),
    runSingleInstance({ channelPath: p, argv: ['racer-B'], onForward: (m) => got.push(m.argv[0]) }),
  ]);
  const primaries = results.filter((r) => r.role === 'primary');
  const secondaries = results.filter((r) => r.role === 'secondary');
  assert.equal(primaries.length, 1);
  assert.equal(secondaries.length, 1);
  assert.equal(secondaries[0].ack.ok, true);
  // 恰好一个实例的参数（竞争失败方）被转发到获胜主实例
  assert.equal(got.length, 1);
  assert.ok(['racer-A', 'racer-B'].includes(got[0]));
  await primaries[0].primary.close();
});
