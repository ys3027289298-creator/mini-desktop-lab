
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldBlockSleep, catchUpAfterWake, refreshPolicy, debounceEvents } from '../src/power.mjs';

test('下载时阻止休眠', () => {
  assert.equal(shouldBlockSleep('download'), true);
});
test('空闲不阻止', () => {
  assert.equal(shouldBlockSleep('idle'), false);
});

test('醒来补偿一次', () => {
  const r = catchUpAfterWake({ lastRunAt: 0, intervalMs: 1000, now: 5000 });
  assert.equal(r.runs, 1);
});
test('未到间隔不补', () => {
  assert.equal(catchUpAfterWake({ lastRunAt: 1000, intervalMs: 1000, now: 500 }).runs, 0);
});
test('超过上限被截断', () => {
  const r = catchUpAfterWake({ lastRunAt: 0, intervalMs: 100, now: 10000, maxMissed: 2 });
  assert.equal(r.runs, 2);
  assert.equal(r.capped, true);
});

test('插电全速', () => {
  assert.equal(refreshPolicy({ onBattery: false, percent: 100 }).hz, 60);
});
test('低电量降频但不为零', () => {
  const r = refreshPolicy({ onBattery: true, percent: 10 });
  assert.ok(r.hz >= 1);
  assert.equal(r.saver, true);
});
test('电池中等频率', () => {
  assert.equal(refreshPolicy({ onBattery: true, percent: 80 }).hz, 30);
});

test('连续同类事件被合并', () => {
  const r = debounceEvents([
    { type: 'sleep', at: 0 }, { type: 'sleep', at: 200 }, { type: 'sleep', at: 900 },
  ]);
  assert.equal(r.length, 2);
});
test('不同类型不合并', () => {
  const r = debounceEvents([{ type: 'sleep', at: 0 }, { type: 'wake', at: 100 }]);
  assert.equal(r.length, 2);
});
test('空事件返回空', () => {
  assert.deepEqual(debounceEvents([]), []);
});
