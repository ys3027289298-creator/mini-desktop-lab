
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequestQueue, createPriorityQueue, createChannelQueue } from '../src/queue.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('并发上限：超出的请求排队，在途数不超过上限', async () => {
  const q = createRequestQueue('priority', { concurrency: 2 });
  let maxInflight = 0;
  let current = 0;
  const jobs = [];
  for (let i = 0; i < 6; i++) {
    jobs.push(q.enqueue('c', async () => {
      current++;
      maxInflight = Math.max(maxInflight, current);
      await sleep(5);
      current--;
      return i;
    }));
  }
  const out = await Promise.all(jobs);
  assert.deepEqual(out, [0, 1, 2, 3, 4, 5]);
  assert.equal(maxInflight, 2);
  await q.destroy();
});

test('可复现调度：同一入队序列重放，出队序号完全一致（优先级队列）', async () => {
  const inputs = [['f'], ['s'], ['f'], ['s'], ['f']];
  const run = async () => {
    const order = [];
    const q = createPriorityQueue({ concurrency: 1, slowChannels: ['s'], onSchedule: (seq) => order.push(seq) });
    await Promise.all(inputs.map(([ch]) => q.enqueue(ch, async () => 1)));
    await q.destroy();
    return order;
  };
  const seq1 = await run();
  const seq2 = await run();
  assert.deepEqual(seq1, seq2);
  // C=1 预留为 0：快车道严格优先，三个 f（序号 0/2/4）先出，慢车道按序号 1/3 收尾
  assert.deepEqual(seq1, [0, 2, 4, 1, 3]);
});

test('可复现调度：通道队列轮询顺序确定', async () => {
  const q = createChannelQueue({ concurrency: 1 });
  const gate = new Promise(() => {});
  const blocker = q.enqueue('z', () => gate); // 占住唯一槽位，后续请求留在各自通道队列
  await sleep(5);
  q.enqueue('a', async () => 1); q.enqueue('a', async () => 1);
  q.enqueue('b', async () => 1); q.enqueue('b', async () => 1);
  // pickNext 是纯规则函数：从游标起 a -> b -> a -> b，游标每次后置一位
  const order = [q.pickNext().channel, q.pickNext().channel, q.pickNext().channel, q.pickNext().channel];
  assert.deepEqual(order, ['a', 'b', 'a', 'b']);
  await q.destroy();
  await Promise.allSettled([blocker]);
});

test('慢通道不堵快通道：慢请求占队时快请求仍被调度', async () => {
  const q = createRequestQueue('priority', { concurrency: 2, slowChannels: ['s'] });
  const gate = new Promise(() => {}); // 永不结束，占住一个槽
  const slow = q.enqueue('s', () => gate);
  await sleep(5);
  const fast = q.enqueue('f', async () => 'fast-done');
  assert.equal(await fast, 'fast-done'); // 快通道没被慢通道堵死
  await q.destroy();
  await Promise.allSettled([slow]);
});

test('destroy 立即拒绝排队中的请求，不等超时', async () => {
  const q = createRequestQueue('priority', { concurrency: 1 });
  const blocker = q.enqueue('s', () => new Promise(() => {})); // 占满唯一槽位
  blocker.catch(() => {});
  await sleep(5);
  const queued = q.enqueue('f', async () => 1);
  await q.destroy(new Error('closed'));
  await assert.rejects(() => queued, /closed/);
});

test('destroy 幂等，重复调用返回同一 Promise', async () => {
  const q = createRequestQueue('priority', { concurrency: 1 });
  const a = q.destroy(new Error('x'));
  const b = q.destroy(new Error('y'));
  assert.equal(a, b);
});

test('destroy 后新入队直接拒绝', async () => {
  const q = createRequestQueue('priority', { concurrency: 1 });
  await q.destroy();
  await assert.rejects(() => q.enqueue('c', async () => 1), /destroyed/);
});

test('destroy 不被永不结束的 job 挂死（latch 立即结算）', async () => {
  const q = createRequestQueue('priority', { concurrency: 2 });
  const pending = [
    q.enqueue('s', () => new Promise(() => {})),
    q.enqueue('s', () => new Promise(() => {})),
  ];
  for (const p of pending) p.catch(() => {}); // destroy 会拒绝它们，必须挂处理避免无主拒绝
  await sleep(5);
  const t0 = performance.now();
  await q.destroy(new Error('closed')); // 必须在微任务内返回，不能等 job
  assert.ok(performance.now() - t0 < 50);
});

test('并发参数非法直接抛错', () => {
  assert.throws(() => createRequestQueue('priority', { concurrency: 0 }), />= 1/);
  assert.throws(() => createRequestQueue('unknown', { concurrency: 1 }), /未知队列模式/);
});
