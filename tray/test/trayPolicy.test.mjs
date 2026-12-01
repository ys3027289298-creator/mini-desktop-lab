
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RATIO_THRESHOLD,
  latencyBound,
  openRatio,
  decideVersion,
  impactCoverage,
  buildPolicy,
} from '../src/trayPolicy.mjs';

const options = { tolerableLatencyMs: 200, independentTimerAvailable: true };

// 构造一个默认「一切正常、只是菜单被吞」的版本结果，用例按需覆盖字段
function versionResult(overrides = {}) {
  return {
    version: 'v1',
    hidden: { opened: 2, total: 20 },
    delivery: { normal: true, powerSaver: true },
    loopPeriodMs: 50,
    ...overrides,
  };
}

test('打开比例计算', () => {
  assert.equal(openRatio({ opened: 3, total: 20 }), 0.15);
});
test('无试验数据返回 null', () => {
  assert.equal(openRatio(null), null);
  assert.equal(openRatio({ opened: 0, total: 0 }), null);
});
test('延迟上界是消息循环周期乘二', () => {
  assert.equal(latencyBound(50), 100);
});
test('比例不低于一半：原生菜单可用，不绕行', () => {
  const d = decideVersion(versionResult({ hidden: { opened: 10, total: 20 } }), options);
  assert.equal(d.strategy, 'none');
  assert.ok(d.reasons.includes('native_menu_works'));
});
test('比例低于一半且前提齐全：一像素窗口', () => {
  const d = decideVersion(versionResult(), options);
  assert.equal(d.strategy, 'onePixel');
});
test('数据不足的版本走原生回调', () => {
  const d = decideVersion(versionResult({ hidden: { opened: 0, total: 0 } }), options);
  assert.equal(d.strategy, 'nativeCallback');
  assert.ok(d.reasons.includes('insufficient_data'));
});
test('延迟上界等于可忍受延迟也算超标', () => {
  const d = decideVersion(versionResult({ loopPeriodMs: 100 }), options); // 上界 200，阈值 200
  assert.equal(d.strategy, 'nativeCallback');
  assert.ok(d.reasons.includes('latency_bound_exceeded'));
});
test('延迟上界超出可忍受延迟走原生回调', () => {
  const d = decideVersion(versionResult({ loopPeriodMs: 150 }), options);
  assert.equal(d.strategy, 'nativeCallback');
});
test('正常模式不投递隐藏窗口消息：前提不成立', () => {
  const d = decideVersion(
    versionResult({ delivery: { normal: false, powerSaver: false } }),
    options,
  );
  assert.equal(d.strategy, 'nativeCallback');
  assert.ok(d.reasons.includes('message_delivery_broken'));
});
test('省电模式冻结且无独立定时器：不能用脏办法', () => {
  const d = decideVersion(
    versionResult({ delivery: { normal: true, powerSaver: false } }),
    { tolerableLatencyMs: 200, independentTimerAvailable: false },
  );
  assert.equal(d.strategy, 'nativeCallback');
  assert.ok(d.reasons.includes('no_independent_timer'));
});
test('省电模式冻结但有独立定时器：脏办法加兜底', () => {
  const d = decideVersion(
    versionResult({ delivery: { normal: true, powerSaver: false } }),
    options,
  );
  assert.equal(d.strategy, 'onePixelWithTimerFallback');
});
test('影响面 = 受影响版本数 / 总版本数', () => {
  const results = [
    versionResult({ version: 'a' }),
    versionResult({ version: 'b', hidden: { opened: 18, total: 20 } }),
    versionResult({ version: 'c' }),
  ];
  assert.deepEqual(impactCoverage(results), { affected: 2, total: 3, ratio: 2 / 3 });
});
test('策略表按版本号索引，未知版本默认原生回调', () => {
  const policy = buildPolicy([versionResult({ version: 'a' })], options);
  assert.equal(policy.gate.get('a').strategy, 'onePixel');
  assert.equal(policy.unknownVersionStrategy, 'nativeCallback');
  assert.equal(RATIO_THRESHOLD, 0.5);
});
