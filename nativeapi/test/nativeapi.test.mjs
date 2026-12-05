
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier, pickFormat, powerPolicy } from '../src/nativeapi.mjs';

function clock() { let t = 0; return { now: () => t, tick: (ms) => { t += ms; } }; }

test('首次通知', () => {
  assert.equal(createNotifier().notify('k', 'hi').shown, true);
});
test('间隔内被节流', () => {
  const c = clock();
  const n = createNotifier({ minIntervalMs: 1000, now: c.now });
  n.notify('k', 'a');
  c.tick(500);
  assert.equal(n.notify('k', 'b').reason, 'throttled');
});
test('间隔后放行', () => {
  const c = clock();
  const n = createNotifier({ minIntervalMs: 1000, now: c.now });
  n.notify('k', 'a');
  c.tick(1200);
  assert.equal(n.notify('k', 'b').shown, true);
});
test('不同 key 互不影响', () => {
  const n = createNotifier();
  n.notify('a', 'x');
  assert.equal(n.notify('b', 'y').shown, true);
});
test('重置后可立即通知', () => {
  const n = createNotifier();
  n.notify('k', 'x'); n.reset('k');
  assert.equal(n.notify('k', 'y').shown, true);
});

test('按偏好选格式', () => {
  assert.equal(pickFormat(['text/html', 'text/plain'], ['text/plain', 'text/html']), 'text/plain');
});
test('无匹配返回 null', () => {
  assert.equal(pickFormat(['image/png'], ['text/plain']), null);
});
test('偏好第一项优先', () => {
  assert.equal(pickFormat(['a', 'b'], ['b', 'a']), 'b');
});

test('接电源满性能', () => {
  assert.equal(powerPolicy({ onBattery: false, level: 0.1 }).fps, 60);
});
test('低电量降频', () => {
  assert.equal(powerPolicy({ onBattery: true, level: 0.15 }).mode, 'saver');
});
test('极低电量更保守', () => {
  const p = powerPolicy({ onBattery: true, level: 0.03 });
  assert.equal(p.mode, 'critical');
  assert.equal(p.sync, 'manual');
});
test('电量健康时仍满性能', () => {
  assert.equal(powerPolicy({ onBattery: true, level: 0.9 }).fps, 60);
});
