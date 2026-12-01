
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueuedIPC, createPrefixPolicy } from '../src/queued-ipc.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('请求经队列并发受控执行', async () => {
  const ipc = createQueuedIPC({ concurrency: 2 });
  let current = 0;
  let maxSeen = 0;
  ipc.handle('work', async () => {
    current++;
    maxSeen = Math.max(maxSeen, current);
    await sleep(5);
    current--;
    return 'ok';
  });
  const results = await Promise.all(Array.from({ length: 5 }, () => ipc.invoke('work')));
  assert.deepEqual(results, ['ok', 'ok', 'ok', 'ok', 'ok']);
  assert.equal(maxSeen, 2);
  await ipc.destroy();
});

test('无处理函数拒绝', async () => {
  const ipc = createQueuedIPC({ concurrency: 1 });
  await assert.rejects(() => ipc.invoke('nope'), /no handler/);
  await ipc.destroy();
});

test('超时拒绝且不泄漏台账', async () => {
  const ipc = createQueuedIPC({ concurrency: 1, timeoutMs: 20 });
  ipc.handle('slow', () => new Promise(() => {}));
  await assert.rejects(() => ipc.invoke('slow'), /timeout/);
  await sleep(5);
  assert.equal(ipc.inflight, 0);
  await ipc.destroy();
});

test('策略拒绝在入队前发生，不占队列槽位', async () => {
  const policy = createPrefixPolicy([{ method: 'fs:read', prefix: '/a/' }]);
  const ipc = createQueuedIPC({ concurrency: 1, policy });
  ipc.handle('fs:read', async (p) => p.path);
  await assert.rejects(() => ipc.invoke('fs:read', { path: '/etc/passwd' }), /outside_prefix|policy denied/);
  assert.equal(await ipc.invoke('fs:read', { path: '/a/x' }), '/a/x');
  assert.equal(ipc.queued, 0);
  await ipc.destroy();
});

test('destroy 拒绝全部在途与排队请求，回调一次性释放', async () => {
  const ipc = createQueuedIPC({ concurrency: 1 });
  ipc.handle('stall', () => new Promise(() => {})); // 永不完成
  const inflight = ipc.invoke('stall');
  await sleep(5);
  const queued = ipc.invoke('stall'); // 唯一槽位被占，排队中
  const results = await Promise.allSettled([inflight, queued]);
  const destroyPromise = ipc.destroy(new Error('window closed'));
  // destroy 本身必须 resolve（不能被永不结束的处理函数挂死）
  await destroyPromise;
  await Promise.allSettled([inflight, queued]);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(ipc.isDestroyed, true);
});

test('destroy 后新调用立即拒绝，不进入队列', async () => {
  const ipc = createQueuedIPC({ concurrency: 1 });
  ipc.handle('x', async () => 1);
  await ipc.destroy();
  await assert.rejects(() => ipc.invoke('x'), /destroyed/);
});

test('同串请求重放，调度顺序一致（onSchedule 记录序号）', async () => {
  const run = () => new Promise((resolve) => {
    const order = [];
    const ipc = createQueuedIPC({
      concurrency: 1,
      slowChannels: ['s'],
      onSchedule: (seq, ch) => order.push({ seq, ch }),
    });
    ipc.handle('f', async () => 1);
    ipc.handle('s', async () => 1);
    const calls = [
      ipc.invoke('f'), ipc.invoke('s'), ipc.invoke('f'),
      ipc.invoke('s'), ipc.invoke('f'),
    ];
    Promise.all(calls).then(() => ipc.destroy()).then(() => resolve(order));
  });
  const a = await run();
  const b = await run();
  assert.deepEqual(a, b); // 可复现：重放得到完全相同的调度序列
  // C=1 快车道严格优先：三个 f（序号 0/2/4）先于两个 s（1/3）
  assert.deepEqual(a.map((e) => e.seq), [0, 2, 4, 1, 3]);
  assert.deepEqual(a.map((e) => e.ch), ['f', 'f', 'f', 's', 's']);
});

test('处理函数抛错时请求拒绝且队列可继续服务', async () => {
  const ipc = createQueuedIPC({ concurrency: 1 });
  let calls = 0;
  ipc.handle('flaky', async () => {
    calls++;
    if (calls === 1) throw new Error('boom');
    return calls;
  });
  await assert.rejects(() => ipc.invoke('flaky'), /boom/);
  assert.equal(await ipc.invoke('flaky'), 2);
  await ipc.destroy();
});
