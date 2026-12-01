
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIPC } from '../src/ipc.mjs';

test('注册并调用', async () => {
  const ipc = createIPC();
  ipc.handle('echo', async (p) => p);
  assert.equal(await ipc.invoke('echo', 42), 42);
});
test('未注册通道抛错', async () => {
  await assert.rejects(() => createIPC().invoke('nope'), /no handler/);
});
test('白名单外的通道拒绝注册', () => {
  const ipc = createIPC();
  ipc.expose('ok');
  assert.equal(ipc.handle('bad', async () => {}).reason, 'not_exposed');
});
test('白名单外调用抛错', async () => {
  const ipc = createIPC();
  ipc.expose('ok');
  ipc.handle('ok', async () => 1);
  await assert.rejects(() => ipc.invoke('other'), /not exposed/);
});
test('白名单内正常', async () => {
  const ipc = createIPC();
  ipc.expose('ok');
  ipc.handle('ok', async () => 'v');
  assert.equal(await ipc.invoke('ok'), 'v');
});
test('超时拒绝', async () => {
  const ipc = createIPC({ timeoutMs: 20 });
  ipc.handle('slow', () => new Promise(() => {}));
  await assert.rejects(() => ipc.invoke('slow'), /timeout/);
});
test('单向事件派发', () => {
  const ipc = createIPC();
  const got = [];
  ipc.on('tick', (p) => got.push(p));
  ipc.emit('tick', 1); ipc.emit('tick', 2);
  assert.deepEqual(got, [1, 2]);
});
test('多监听者都收到', () => {
  const ipc = createIPC();
  let n = 0;
  ipc.on('x', () => n++); ipc.on('x', () => n++);
  ipc.emit('x', null);
  assert.equal(n, 2);
});
test('监听计数', () => {
  const ipc = createIPC();
  ipc.on('a', () => {});
  assert.equal(ipc.listenerCount('a'), 1);
});
