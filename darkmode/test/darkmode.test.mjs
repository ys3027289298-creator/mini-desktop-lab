
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isHardcoded, coverage, meetsThreshold, extractToken, extractAll,
  nativeThemeCall, scrollbarScheme,
  planBoot, reorderBeforeFirstFrame, themeReadyBeforePaint,
  prioritizeSurfaces, planByFrequency,
  luminance, contrastRatio, auditContrasts,
  rankStrategies, withinTolerance, applyOnce, switchTwice,
} from '../src/darkmode.mjs';

// 1. 写死颜色抽取与覆盖率
test('hex 颜色算写死', () => {
  assert.equal(isHardcoded('background: #fff;'), true);
});
test('rgb/rgba 颜色算写死', () => {
  assert.equal(isHardcoded('color: rgba(0, 0, 0, 0.6);'), true);
  assert.equal(isHardcoded('color: rgb(30,30,30);'), true);
});
test('颜色关键字算写死，inherit/transparent 不算', () => {
  assert.equal(isHardcoded('color: white;'), true);
  assert.equal(isHardcoded('color: inherit;'), false);
  assert.equal(isHardcoded('background: transparent;'), false);
});
test('变量引用不算写死，#id 选择器不误判', () => {
  assert.equal(isHardcoded('color: var(--c-fg);'), false);
  assert.equal(isHardcoded('#dialog { display: block; }'), false);
});
test('覆盖率 = 变量样式数 / 总样式数', () => {
  const r = coverage(['color: var(--c-fg);', 'background: #fff;', 'border: 1px solid rgb(0,0,0);']);
  assert.equal(r.total, 3);
  assert.equal(r.hardcoded, 2);
  assert.equal(r.rate, 1 / 3);
});
test('空表覆盖率为 1 而不是除零', () => {
  assert.deepEqual(coverage([]), { total: 0, hardcoded: 0, rate: 1 });
});
test('低于阈值放行失败并给出差距', () => {
  const res = meetsThreshold(['a: #fff;', 'b: var(--x);'], 0.9);
  assert.equal(res.ok, false);
  assert.ok(res.gap > 0);
});
test('达到阈值放行且差距为零', () => {
  const res = meetsThreshold(['a: var(--x);', 'b: var(--y);'], 0.8);
  assert.equal(res.ok, true);
  assert.equal(res.gap, 0);
});
test('抽取生成稳定 token，同色值复用同一变量', () => {
  const one = extractToken('#ffffff');
  assert.equal(one.changed, true);
  assert.match(one.rule, /^var\(--c-/);
  assert.equal(extractToken('#ffffff').token, one.token);
  assert.equal(extractToken('var(--x)').changed, false);
});
test('整批抽取后没有写死颜色残留', () => {
  const { rules, tokens } = extractAll(['#ffffff', '#ffffff', '#333333']);
  assert.ok(rules.every((r) => r.startsWith('var(')));
  assert.equal(Object.keys(tokens).length, 2);
});

// 2. 原生控件按接口能力分支
test('Windows 走 usesDarkMode 并传布尔', () => {
  const r = nativeThemeCall('win32', 'dark', { usesDarkMode: () => {} });
  assert.equal(r.ok, true);
  assert.equal(r.call.api, 'usesDarkMode');
  assert.deepEqual(r.call.args, [true]);
});
test('macOS 走 appearance 并传外观名', () => {
  const r = nativeThemeCall('darwin', 'light', { appearance: () => {} });
  assert.deepEqual(r.call.args, ['NSAppearanceNameAqua']);
});
test('Linux 走 gtk 深色偏好', () => {
  const r = nativeThemeCall('linux', 'dark', { gtkThemePreferDark: () => {} });
  assert.equal(r.call.args[0], true);
});
test('接口不存在按能力缺失处理，不靠版本号兜底', () => {
  assert.equal(nativeThemeCall('win32', 'dark', {}).reason, 'interface-missing');
  assert.equal(nativeThemeCall('haiku', 'dark', {}).reason, 'unknown-platform');
});
test('滚动条靠 color-scheme 跟随，网页样式管不到原生滚动条', () => {
  assert.deepEqual(scrollbarScheme('dark'), { property: 'color-scheme', value: 'dark' });
  assert.equal(scrollbarScheme('light').value, 'light');
});

// 3. 启动时序：首帧前定主题
test('先渲染后读配置判为闪烁风险', () => {
  const r = planBoot(['init', 'render first frame', 'read config']);
  assert.equal(r.flashRisk, true);
});
test('先读配置后渲染无闪烁风险', () => {
  const r = planBoot(['init', 'read config', 'render first frame']);
  assert.equal(r.flashRisk, false);
});
test('重排把读配置插到首帧之前', () => {
  const r = reorderBeforeFirstFrame(['init', 'render first frame', 'read config']);
  assert.equal(r.ok, true);
  assert.ok(r.steps.indexOf('read config') < r.steps.indexOf('render first frame'));
});
test('没有读配置步骤直接失败，不默默重排', () => {
  assert.equal(reorderBeforeFirstFrame(['init', 'paint']).reason, 'no-config-read');
});
test('主题阶段不晚于首帧阶段才达标', () => {
  assert.equal(themeReadyBeforePaint(2, 3), true);
  assert.equal(themeReadyBeforePaint(3, 2), false);
});

// 4. 可见频率取舍
test('高频界面排在前面，同分按面积', () => {
  const list = [
    { name: 'settings', visiblePerDay: 1, area: 10 },
    { name: 'main', visiblePerDay: 50, area: 80 },
    { name: 'dialog', visiblePerDay: 50, area: 20 },
  ];
  assert.deepEqual(prioritizeSurfaces(list).map((s) => s.name), ['main', 'dialog', 'settings']);
});
test('预算内覆盖高频，预算外的明确挂起', () => {
  const surfaces = [
    { name: 'main', visiblePerDay: 50, area: 60 },
    { name: 'sidebar', visiblePerDay: 20, area: 30 },
    { name: 'rare', visiblePerDay: 1, area: 20 },
  ];
  const plan = planByFrequency(surfaces, 90);
  assert.deepEqual(plan.chosen, ['main', 'sidebar']);
  assert.deepEqual(plan.deferred, ['rare']);
  assert.equal(plan.remaining, 0);
});

// 5. 对比度反例
test('黑白对比度为 21:1', () => {
  assert.ok(Math.abs(contrastRatio([255, 255, 255], [0, 0, 0]) - 21) < 0.01);
});
test('深底配浅字过线，浅灰字配浅底不过线', () => {
  assert.equal(contrastRatio([240, 240, 240], [30, 30, 30]) >= 4.5, true);
  assert.equal(contrastRatio([120, 120, 120], [90, 90, 90]) < 4.5, true);
});
test('只改背景不改文字色会被体检抓出来', () => {
  const bad = auditContrasts([
    { name: 'body', fg: [80, 80, 80], bg: [30, 30, 30] },
    { name: 'ok', fg: [240, 240, 240], bg: [30, 30, 30] },
  ]);
  assert.deepEqual(bad.map((f) => f.name), ['body']);
});
test('亮度取值在 0-1 区间', () => {
  assert.equal(luminance([0, 0, 0]), 0);
  assert.ok(luminance([255, 255, 255]) > 0.99);
});

// 6. 两套实现排序
test('按切换耗时排序，耗时相同比产物体积', () => {
  const ranked = rankStrategies([
    { name: 'dual-sheet', switchMs: 120, bundleBytes: 40_000 },
    { name: 'css-vars', switchMs: 2, bundleBytes: 22_000 },
  ]);
  assert.deepEqual(ranked.map((s) => s.name), ['css-vars', 'dual-sheet']);
});

// 7. 验收：两成误差与幂等
test('偏差 20% 内通过，超出失败，目标为零时要求精确', () => {
  assert.equal(withinTolerance(0.84, 1.0), true);
  assert.equal(withinTolerance(0.7, 1.0), false);
  assert.equal(withinTolerance(0, 0), true);
  assert.equal(withinTolerance(0.01, 0), false);
});
test('同一主题连切两次颜色完全一致', () => {
  const config = { palette: { dark: { bg: '#1e1e1e', fg: '#e8e8e8' } } };
  const r = switchTwice(config, 'dark');
  assert.equal(r.idempotent, true);
  assert.deepEqual(r.colors, { bg: '#1e1e1e', fg: '#e8e8e8' });
});
test('同样的入参每次应用结果相同', () => {
  const config = { palette: { light: { bg: '#fff' } } };
  assert.deepEqual(applyOnce(config, 'light', { mode: 'dark' }), applyOnce(config, 'light', { mode: 'dark' }));
});
