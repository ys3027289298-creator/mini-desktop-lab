
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { group, layout, thumb, jumpList, activate, orderPreview, previewList, recaptureInterval, shouldRecapture, createPushConsent, applyBadge, clearBadge, groupBadge, compareStrategies, chooseLayout } from '../src/taskbar.mjs';

test('同应用窗口归一组', () => {
  const r = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  assert.equal(r[0].count, 2);
});
test('不同应用分开', () => {
  const r = group([{ app: 'a' }, { app: 'b' }], (w) => w.app);
  assert.equal(r.length, 2);
});
test('合并时每组一个图标', () => {
  const g = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  assert.equal(layout(g, { combine: true })[0].display, 1);
});
test('不合并时每个窗口一个图标', () => {
  const g = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  assert.equal(layout(g, { combine: false }).length, 2);
});
test('缩略图保持比例', () => {
  const r = thumb({ width: 800, height: 600 }, { width: 160, height: 160 });
  assert.equal(r.width / r.height, 800 / 600);
});
test('缩略图不超出盒子', () => {
  const r = thumb({ width: 800, height: 600 }, { width: 160, height: 160 });
  assert.ok(r.width <= 160 && r.height <= 160);
});
test('跳转列表受限', () => {
  assert.equal(jumpList(new Array(20), { max: 5 }).length, 5);
});
test('文件不足全列出', () => {
  assert.equal(jumpList([1, 2]).length, 2);
});

test('切换窗口时更新激活时间戳', () => {
  const w = activate([{ id: 1, activatedAt: 1 }, { id: 2, activatedAt: 2 }], 1, 9);
  assert.equal(w[0].activatedAt, 9);
  assert.equal(w[1].activatedAt, 2);
});
test('预览按激活时间排，最新的第一', () => {
  const wins = [{ id: 'a', activatedAt: 5 }, { id: 'b', activatedAt: 9 }, { id: 'c', activatedAt: 1 }];
  assert.deepEqual(orderPreview(wins).map((w) => w.id), ['b', 'a', 'c']);
});
test('预览不按打开顺序排', () => {
  // 打开顺序 a,b,c，但 c 最先打开、a 最后聚焦
  const wins = [{ id: 'a', openedAt: 3, activatedAt: 30 }, { id: 'b', openedAt: 1, activatedAt: 10 }, { id: 'c', openedAt: 2, activatedAt: 20 }];
  assert.equal(orderPreview(wins)[0].id, 'a');
});
test('没有激活时间戳的排在后面', () => {
  const wins = [{ id: 'old' }, { id: 'new', activatedAt: 7 }];
  assert.deepEqual(orderPreview(wins).map((w) => w.id), ['new', 'old']);
});
test('时间戳相同保持原顺序', () => {
  const wins = [{ id: 'x', activatedAt: 1 }, { id: 'y', activatedAt: 1 }];
  assert.deepEqual(orderPreview(wins).map((w) => w.id), ['x', 'y']);
});
test('刚切换的窗口在预览里排第一并带缩略图', () => {
  const wins = activate([{ id: 'a', width: 800, height: 600 }, { id: 'b', width: 800, height: 600 }], 'b', 10);
  const r = previewList(wins, { width: 160, height: 160 });
  assert.equal(r[0].id, 'b');
  assert.ok(r[0].thumb.width > 0);
});

test('失焦时重抓缩略图', () => {
  // 第一次显示抓过，之后内容改了半天，失焦必须重抓
  assert.equal(shouldRecapture({ focused: false, lastCapturedAt: 0, now: 10000, changesPerMinute: 1 }), true);
});
test('聚焦时不在中途抓', () => {
  assert.equal(shouldRecapture({ focused: true, lastCapturedAt: 0, now: 10000, changesPerMinute: 1 }), false);
});
test('第一次显示就要抓', () => {
  assert.equal(shouldRecapture({ focused: false, lastCapturedAt: null, now: 0, changesPerMinute: 1 }), true);
});
test('刚抓过不重复抓', () => {
  assert.equal(shouldRecapture({ focused: false, lastCapturedAt: 9500, now: 10000, changesPerMinute: 6 }), false);
});
test('变化越频繁重抓间隔越短', () => {
  assert.ok(recaptureInterval(120) < recaptureInterval(6));
});
test('重抓间隔有上下限', () => {
  assert.equal(recaptureInterval(1e6), 500);
  assert.equal(recaptureInterval(0), 10000);
});

test('推送未授权时拒绝', () => {
  const consent = createPushConsent();
  const r = applyBadge([{ id: 'a' }], { source: 'p', windowId: 'a', count: 2 }, consent);
  assert.equal(r.reason, 'no_permission');
});
test('推送先挂起，授权后才收', () => {
  const consent = createPushConsent();
  assert.equal(consent.request('p').status, 'pending');
  assert.deepEqual(consent.pending(), ['p']);
  consent.grant('p');
  assert.equal(consent.can('p'), true);
  assert.deepEqual(consent.pending(), []);
});
test('被拒绝的推送不再弹', () => {
  const consent = createPushConsent({ denied: ['p'] });
  assert.equal(consent.request('p').status, 'denied');
});
test('标记必须点名窗口', () => {
  const consent = createPushConsent({ granted: ['p'] });
  const r = applyBadge([{ id: 'a' }], { source: 'p', count: 1 }, consent);
  assert.equal(r.reason, 'window_required');
});
test('标记下沉到具体窗口', () => {
  const consent = createPushConsent({ granted: ['p'] });
  const wins = [{ id: 'a' }, { id: 'b' }];
  const r = applyBadge(wins, { source: 'p', windowId: 'b', count: 3 }, consent);
  assert.equal(r.ok, true);
  assert.equal(r.windows.find((w) => w.id === 'b').badge, 3);
  assert.equal(r.windows.find((w) => w.id === 'a').badge ?? 0, 0);
});
test('未知窗口不接', () => {
  const consent = createPushConsent({ granted: ['p'] });
  assert.equal(applyBadge([{ id: 'a' }], { source: 'p', windowId: 'z' }, consent).reason, 'unknown_window');
});
test('标记在预览缩略图上显示', () => {
  const wins = [{ id: 'a', title: 'A', width: 100, height: 100, activatedAt: 2, badge: 2 }, { id: 'b', width: 100, height: 100, activatedAt: 1 }];
  const r = previewList(wins, { width: 40, height: 40 });
  assert.equal(r[0].badge, 2);
  assert.equal(r[1].badge, 0);
});
test('清除只清目标窗口', () => {
  const r = clearBadge([{ id: 'a', badge: 1 }, { id: 'b', badge: 2 }], 'b');
  assert.equal(r[0].badge, 1);
  assert.equal(r[1].badge, 0);
});
test('组图标汇总但不替窗口决定归属', () => {
  const r = groupBadge([{ id: 'a', badge: 1 }, { id: 'b', badge: 2 }, { id: 'c' }]);
  assert.equal(r.count, 3);
  assert.deepEqual([...r.perWindow.keys()], ['a', 'b']);
});

test('不合并永远占用更宽、图标更多', () => {
  const g = group([{ app: 'a' }, { app: 'a' }, { app: 'b' }], (w) => w.app);
  const c = compareStrategies(g);
  assert.ok(c.never.occupiedPx > c.combine.occupiedPx);
  assert.equal(c.combine.icons, 2);
  assert.equal(c.never.icons, 3);
});
test('十几个同类窗口：合并省地方也少扫图标', () => {
  const wins = Array.from({ length: 12 }, (_, i) => ({ app: 'doc', id: i }));
  const g = group(wins, (w) => w.app);
  const c = compareStrategies(g);
  assert.ok(c.combine.occupiedPx < c.never.occupiedPx);
  assert.ok(c.combine.lookupMs < c.never.lookupMs);
  assert.equal(c.recommended, 'combine');
});
test('两个窗口：不合并一眼看全，省掉点击，找得更快', () => {
  const g = group([{ app: 'a' }, { app: 'a' }], (w) => w.app);
  const c = compareStrategies(g);
  assert.ok(c.never.lookupMs < c.combine.lookupMs);
  assert.equal(c.recommended, 'never');
  assert.equal(c.reason, 'lookup');
});
test('全是单窗口组：没有多余点击，按屏幕占用选合并', () => {
  const wins = Array.from({ length: 8 }, (_, i) => ({ app: 'app' + i, id: i }));
  const g = group(wins, (w) => w.app);
  const c = compareStrategies(g);
  assert.equal(c.combine.lookupMs, c.never.lookupMs);
  assert.equal(c.recommended, 'combine');
  assert.equal(c.reason, 'tie_space');
});
test('大规模：不合并放不下，按指标选合并', () => {
  const wins = Array.from({ length: 80 }, (_, i) => ({ app: 'same', id: i }));
  const g = group(wins, (w) => w.app);
  const c = compareStrategies(g, { barWidth: 1000 });
  assert.equal(c.never.fits, false);
  assert.equal(c.combine.fits, true);
  assert.equal(c.recommended, 'combine');
  assert.equal(c.reason, 'fit');
});
test('都放不下时按屏幕占用选小者', () => {
  const wins = Array.from({ length: 40 }, (_, i) => ({ app: 's', id: i }));
  const g = group(wins, (w) => w.app);
  const c = compareStrategies(g, { barWidth: 0 });
  assert.equal(c.recommended, 'combine');
  assert.equal(c.reason, 'overflow');
});
test('按结论生成布局', () => {
  const wins = Array.from({ length: 12 }, (_, i) => ({ app: 'doc', id: i }));
  const g = group(wins, (w) => w.app);
  const r = chooseLayout(g);
  assert.equal(r.recommended, 'combine');
  assert.equal(r.layout.length, 1);
});
