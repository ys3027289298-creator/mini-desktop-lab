
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mode,
  canExit,
  reconcile,
  viewport,
  platformAttribute,
  suppressedNotifications,
  currentScreen,
  fullscreenBounds,
  planExit,
  relayout,
  chooseFullscreenKind,
  screenSnapshot,
} from '../src/fullscreen.mjs';

test('独占模式隐藏光标', () => {
  assert.equal(mode({ exclusive: true }).cursorHidden, true);
});
test('无边框模式不隐藏光标', () => {
  assert.equal(mode({ windowed: true }).cursorHidden, false);
});
test('普通模式', () => {
  assert.equal(mode({}).mode, 'normal');
});
test('非全屏不能退出', () => {
  assert.equal(canExit('normal', 'Escape').reason, 'not_fullscreen');
});
test('全屏按 Esc 可退', () => {
  assert.equal(canExit('borderless', 'Escape').can, true);
});
test('禁用 Esc 时不可退', () => {
  assert.equal(canExit('exclusive', 'Escape', { allowEsc: false }).reason, 'esc_disabled');
});
test('其他键不退出', () => {
  assert.equal(canExit('borderless', 'Enter').reason, 'wrong_key');
});
test('状态一致不变', () => {
  assert.equal(reconcile(true, true).changed, false);
});
test('系统退出要跟随', () => {
  const r = reconcile(true, false);
  assert.equal(r.isFull, false);
  assert.equal(r.changed, true);
});
test('全屏用整个屏幕', () => {
  assert.equal(viewport(true, { width: 1920, height: 1080 }).width, 1920);
});
test('非全屏留边距', () => {
  assert.equal(viewport(false, { width: 1920, height: 1080 }).inset, 20);
});

// 独占属性：两个主流桌面平台都能取到独占属性并抑制通知（真实符号由平台窗口管理器提供）
test('Windows 独占属性抑制通知', () => {
  const a = platformAttribute('win32');
  assert.notEqual(a.attribute, null);
  assert.equal(a.suppressNotifications, true);
});
test('macOS 同样能取到独占属性并抑制通知', () => {
  const a = platformAttribute('darwin');
  assert.notEqual(a.attribute, null);
  assert.equal(a.suppressNotifications, true);
});
test('未知平台拿不到独占属性也不抑制通知', () => {
  const a = platformAttribute('linux');
  assert.equal(a.attribute, null);
  assert.equal(a.suppressNotifications, false);
});

// 被抑制通知数 = 演示时长 / 平均间隔，向下取整
test('抑制条数按时长除以间隔向下取整', () => {
  assert.equal(suppressedNotifications(10 * 60 * 1000, 2 * 60 * 1000), 5);
});
test('不足一个间隔记 0 条', () => {
  assert.equal(suppressedNotifications(90 * 1000, 2 * 60 * 1000), 0);
});
test('间隔非法返回 0', () => {
  assert.equal(suppressedNotifications(1000, 0), 0);
});

// 多屏：按窗口中心点判断所在屏
const screens = [
  { id: 'main', x: 0, y: 0, w: 1920, h: 1080 },
  { id: 'second', x: 1920, y: 0, w: 1920, h: 1080 },
];
test('窗口中心在第二屏则归第二屏', () => {
  assert.equal(currentScreen({ x: 2500, y: 100, w: 400, h: 300 }, screens).id, 'second');
});
test('窗口中心在主屏则归主屏', () => {
  assert.equal(currentScreen({ x: 100, y: 100, w: 400, h: 300 }, screens).id, 'main');
});
test('中心落在空隙回退主屏', () => {
  const gapped = [
    { id: 'a', x: 0, y: 0, w: 100, h: 100 },
    { id: 'b', x: 500, y: 0, w: 100, h: 100 },
  ];
  const primary = gapped[0];
  assert.equal(currentScreen({ x: 250, y: 0, w: 100, h: 100 }, gapped, primary).id, 'a');
});
test('无屏幕时回退传入的主屏', () => {
  const primary = { id: 'main', x: 0, y: 0, w: 800, h: 600 };
  assert.equal(currentScreen({ x: 0, y: 0, w: 1, h: 1 }, [], primary), primary);
});

// 全屏区域按所在屏，而不是主屏
test('在第二屏全屏时区域覆盖第二屏', () => {
  const b = fullscreenBounds({ x: 2500, y: 100, w: 400, h: 300 }, screens, screens[0]);
  assert.deepEqual(
    { x: b.x, y: b.y, width: b.width, height: b.height },
    { x: 1920, y: 0, width: 1920, height: 1080 },
  );
  assert.equal(b.screen, 'second');
});
test('无屏可用时全屏区域为 null', () => {
  assert.equal(fullscreenBounds({ x: 0, y: 0, w: 1, h: 1 }, [], null), null);
});

// 退出拦截：先保存（进度取最后操作时间）再退出
test('有操作时拦截、保存最后进度再退出', () => {
  const r = planExit({ lastUserActionAt: 1000, now: 5000 });
  assert.equal(r.intercepted, true);
  assert.equal(r.save, true);
  assert.equal(r.progressAt, 1000);
  assert.equal(r.staleMs, 4000);
  assert.equal(r.exit, true);
});
test('从无操作时拦截但不保存直接退出', () => {
  const r = planExit({ lastUserActionAt: null, now: 5000 });
  assert.equal(r.intercepted, true);
  assert.equal(r.save, false);
  assert.equal(r.exit, true);
});

// 分辨率变化才重排
test('分辨率变化触发重排并按新尺寸布局', () => {
  const r = relayout({ width: 1920, height: 1080 }, { width: 1280, height: 720 });
  assert.equal(r.relayout, true);
  assert.equal(r.reason, 'resolution_changed');
  assert.deepEqual(r.viewport, { width: 1280, height: 720, inset: 0 });
});
test('尺寸未变不重排', () => {
  const r = relayout({ width: 1920, height: 1080 }, { width: 1920, height: 1080 });
  assert.equal(r.relayout, false);
  assert.equal(r.reason, 'unchanged');
});
test('缺屏幕信息不重排', () => {
  assert.equal(relayout(null, { width: 1, height: 1 }).relayout, false);
});

// 取舍：干净但慢 vs 快但会被通知盖住
test('优先干净选独占并抑制通知', () => {
  const r = chooseFullscreenKind('clean');
  assert.equal(r.kind, 'exclusive');
  assert.equal(r.notifications, 'suppressed');
  assert.ok(r.switchMs > chooseFullscreenKind('fast_switch').switchMs);
});
test('优先切换快选窗口化但通知浮层', () => {
  const r = chooseFullscreenKind('fast_switch');
  assert.equal(r.kind, 'borderless');
  assert.equal(r.notifications, 'floating');
});
test('未知偏好回退窗口化并标注原因', () => {
  assert.equal(chooseFullscreenKind('whatever').reason, 'unknown_priority');
});
test('可覆盖切换延迟', () => {
  assert.equal(chooseFullscreenKind('clean', { exclusiveSwitchMs: 500 }).switchMs, 500);
});

// 反例：启动时读一次的屏幕快照在换屏后过期
test('TTL 内快照有效', () => {
  const s = screenSnapshot({ width: 1920, height: 1080 }, { at: 0, now: 100, ttlMs: 500 });
  assert.equal(s.valid, true);
  assert.equal(s.stale, false);
});
test('超过 TTL 快照过期不能再用于全屏', () => {
  const s = screenSnapshot({ width: 1920, height: 1080 }, { at: 0, now: 1000, ttlMs: 500 });
  assert.equal(s.valid, false);
  assert.equal(s.stale, true);
});
test('不设 TTL 时快照恒有效（调用方自行负责刷新）', () => {
  const s = screenSnapshot({ width: 1 }, { at: 0, now: 99999 });
  assert.equal(s.valid, true);
});
