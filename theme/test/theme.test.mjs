
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveMode, applyTheme, safeAccent, titleBarColor, loadSetting } from '../src/theme.mjs';

test('跟随系统深色', () => {
  assert.equal(resolveMode('system', 'dark'), 'dark');
});
test('跟随系统浅色', () => {
  assert.equal(resolveMode('system', 'light'), 'light');
});
test('强制深色', () => {
  assert.equal(resolveMode('dark', 'light'), 'dark');
});
test('强制浅色', () => {
  assert.equal(resolveMode('light', 'dark'), 'light');
});

test('主题未变不重绘', () => {
  assert.equal(applyTheme('dark', 'dark').changed, false);
});
test('主题变化要重绘', () => {
  assert.equal(applyTheme('dark', 'light').needsRepaint, true);
});

test('对比度够就保留', () => {
  assert.equal(safeAccent('#000', '#fff', () => 10), '#000');
});
test('对比度不够回退', () => {
  assert.notEqual(safeAccent('#eee', '#fff', () => 1), '#eee');
});

test('深色标题栏', () => {
  assert.equal(titleBarColor('dark'), '#1e1e1e');
});
test('浅色标题栏', () => {
  assert.equal(titleBarColor('light'), '#fafafa');
});

test('已存设置保留', () => {
  assert.equal(loadSetting('dark'), 'dark');
});
test('未存过跟随系统', () => {
  assert.equal(loadSetting(null), 'system');
});
test('非法值回退系统', () => {
  assert.equal(loadSetting('blue'), 'system');
});
