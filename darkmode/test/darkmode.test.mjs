
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolve, contrast, cost, palette, auditPalette, planBatches, applyBatches,
  activeTheme, pickAsset, createSystemThemeWatcher, LIFECYCLE,
} from '../src/darkmode.mjs';

test('手动深色优先', () => {
  assert.equal(resolve('dark', false).mode, 'dark');
});
test('手动来源是手动', () => {
  assert.equal(resolve('light', true).source, 'manual');
});
test('跟随系统深色', () => {
  assert.equal(resolve('auto', true).mode, 'dark');
});
test('跟随系统浅色', () => {
  assert.equal(resolve('auto', false).mode, 'light');
});
test('黑白对比度高', () => {
  assert.ok(contrast('#000000', '#ffffff').ratio > 20);
});
test('黑白合格', () => {
  assert.equal(contrast('#000000', '#ffffff').ok, true);
});
test('浅灰对白不合格', () => {
  assert.equal(contrast('#cccccc', '#ffffff').ok, false);
});
test('黑白对比度约为二十一', () => {
  assert.ok(contrast('#000000', '#ffffff').ratio > 20.9);
});
test('正文阈值是四点五', () => {
  assert.equal(contrast('#777777', '#ffffff').min, 4.5);
});
test('大号字阈值是三点', () => {
  const r = contrast('#949494', '#ffffff', { large: true });
  assert.equal(r.min, 3);
  assert.equal(r.ok, true);
});
test('取反式深色对比度掉到二比一附近', () => {
  // 底色和文字一起取反后都变暗，灰阶被压到一起，正文对比度只剩约 2:1
  const r = contrast('#555555', '#222222');
  assert.ok(r.ratio < 2.5);
  assert.equal(r.ok, false);
});
test('深色独立色值正文合格', () => {
  assert.equal(contrast(palette('dark').text, palette('dark').bg).ok, true);
});
test('浅色独立色值正文合格', () => {
  assert.equal(contrast(palette('light').text, palette('light').bg).ok, true);
});
test('深色不是浅色取反', () => {
  assert.notEqual(palette('dark').bg, invertize(palette('light').bg));
});
test('深色整套色值都达标', () => {
  assert.equal(auditPalette('dark').ok, true);
});
test('浅色整套色值都达标', () => {
  assert.equal(auditPalette('light').ok, true);
});
test('变量少不算重', () => {
  assert.equal(cost(100).heavy, false);
});
test('变量多算重', () => {
  assert.equal(cost(300).heavy, true);
});
test('切换耗时和变量数成正比', () => {
  assert.equal(cost(10).ms, 20);
});
test('分批后单帧耗时下降', () => {
  const vars = [
    { name: '--bg', layer: 'background' }, { name: '--fg', layer: 'text' },
    { name: '--line', layer: 'border' }, { name: '--fg2', layer: 'text' },
  ];
  const plan = planBatches(vars, { batchSize: 2 });
  assert.ok(plan.maxFrameMs <= 4);
});
test('分批次序按视线：背景在文字之前', () => {
  const vars = [{ name: '--fg', layer: 'text' }, { name: '--bg', layer: 'background' }];
  const plan = planBatches(vars, { batchSize: 1 });
  assert.equal(plan.batches[0].layer, 'background');
  assert.equal(plan.batches[1].layer, 'text');
});
test('所有变量都被分批覆盖', () => {
  const vars = Array.from({ length: 60 }, (_, i) => ({ name: `--v${i}`, layer: 'text' }));
  const plan = planBatches(vars, { batchSize: 25 });
  assert.equal(plan.batches.reduce((s, b) => s + b.names.length, 0), 60);
});
test('分批总耗时包含切片但单帧更短', () => {
  const vars = Array.from({ length: 100 }, (_, i) => ({ name: `--v${i}`, layer: 'text' }));
  const plan = planBatches(vars, { batchSize: 25 });
  assert.ok(plan.totalMs > plan.unsplitMs);
});
test('空变量不分批', () => {
  assert.deepEqual(planBatches([]).batches, []);
});
test('应用分批后计数正确', () => {
  const vars = [{ name: '--bg', layer: 'background' }, { name: '--fg', layer: 'text' }];
  const plan = planBatches(vars, { batchSize: 1 });
  let n = 0;
  const r = applyBatches(plan.batches, () => n++);
  assert.equal(r.applied, 2);
});
test('每批结束让出一帧', () => {
  const vars = Array.from({ length: 50 }, (_, i) => ({ name: `--v${i}`, layer: 'text' }));
  const plan = planBatches(vars, { batchSize: 25 });
  let a = 0;
  const r = applyBatches(plan.batches, () => {}, { onFrame: () => a++ });
  assert.equal(r.frames, 2);
  assert.equal(a, 2);
});
test('配置里是深色就用深色', () => {
  assert.equal(activeTheme({ theme: 'dark' }, false), 'dark');
});
test('配置是 system 时问系统', () => {
  assert.equal(activeTheme({ theme: 'system' }, true), 'dark');
});
test('没配置默认跟随系统', () => {
  assert.equal(activeTheme({}, false), 'light');
});
test('深色选深色图', () => {
  const cat = { logo: { light: 'logo-light.png', dark: 'logo-dark.png' } };
  assert.equal(pickAsset('logo', 'dark', cat).src, 'logo-dark.png');
});
test('浅色选浅色图', () => {
  const cat = { logo: { light: 'logo-light.png', dark: 'logo-dark.png' } };
  assert.equal(pickAsset('logo', 'light', cat).src, 'logo-light.png');
});
test('缺深色资源明确报错而不是降亮度', () => {
  const cat = { hero: { light: 'hero-light.png' } };
  assert.equal(pickAsset('hero', 'dark', cat).reason, 'missing_dark');
});
test('图片条目不存在报告缺资源', () => {
  assert.equal(pickAsset('nope', 'dark', {}).reason, 'missing');
});
test('监听挂在窗口创建之前会拒绝', () => {
  const w = createSystemThemeWatcher({ subscribe: () => () => {} });
  assert.equal(w.attach('app-ready').reason, 'too_early');
  assert.equal(w.attached, false);
});
test('窗口创建之后注册成功', () => {
  const w = createSystemThemeWatcher({ subscribe: () => () => {} });
  assert.equal(w.attach('window-created').ok, true);
  assert.equal(w.attached, true);
});
test('重启后重新注册得到新监听', () => {
  // 模拟重启：旧 watcher 随进程消失，新 watcher 挂载
  const a = createSystemThemeWatcher({ subscribe: () => () => {} });
  a.attach('window-created');
  const b = createSystemThemeWatcher({ subscribe: () => () => {} });
  assert.equal(b.attach('window-created').ok, true);
});
test('重复挂载不叠加监听', () => {
  let subs = 0;
  const w = createSystemThemeWatcher({ subscribe: () => { subs++; return () => {}; } });
  w.attach('window-created');
  w.attach('window-created');
  assert.equal(subs, 1);
});
test('系统切换能触发回调', () => {
  let fire = null;
  const w = createSystemThemeWatcher({
    subscribe: (fn) => { fire = fn; return () => {}; },
    onChange: (d) => { got = d; },
  });
  let got = null;
  w.attach('window-created');
  fire(true);
  assert.equal(got, true);
});
test('卸载后监听计数归零', () => {
  const w = createSystemThemeWatcher({ subscribe: () => () => {} });
  w.attach('window-created');
  w.detach();
  assert.equal(w.attached, false);
});
test('生命周期顺序固定', () => {
  assert.equal(LIFECYCLE.indexOf('window-created') > LIFECYCLE.indexOf('app-ready'), true);
});

function invertize(hex) {
  const v = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => 255 - parseInt(v.slice(i, i + 2), 16));
  return '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join('');
}
