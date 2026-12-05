
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskbarProgress, recentItems, shouldRefreshThumb, badge } from '../src/dock.mjs';

test('正常进度', () => {
  const p = taskbarProgress(5, 10);
  assert.equal(p.value, 0.5);
});
test('不确定态', () => {
  assert.equal(taskbarProgress(0, 0, 'indeterminate').state, 'indeterminate');
});
test('错误态', () => {
  assert.equal(taskbarProgress(5, 10, 'error').state, 'error');
});
test('零总数不显示', () => {
  assert.equal(taskbarProgress(0, 0).state, 'none');
});
test('进度不超过 1', () => {
  assert.equal(taskbarProgress(20, 10).value, 1);
});

test('零清除徽标', () => {
  assert.equal(badge(0).clear, true);
});
test('正数显示', () => {
  assert.equal(badge(3).text, '3');
});
test('超 99 显示加号', () => {
  assert.equal(badge(120).text, '99+');
});
test('负数也清除', () => {
  assert.equal(badge(-1).clear, true);
});

test('最近项去重', () => {
  const r = recentItems([{ path: 'a' }, { path: 'a' }, { path: 'b' }]);
  assert.equal(r.length, 2);
});
test('超过上限截断', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ path: 'p' + i }));
  assert.equal(recentItems(items, { max: 5 }).length, 5);
});

test('可见时不刷新缩略图', () => {
  assert.equal(shouldRefreshThumb(true, 0, 10000), false);
});
test('最小化且陈旧要刷新', () => {
  assert.equal(shouldRefreshThumb(false, 0, 10000), true);
});
test('刚画过不刷新', () => {
  assert.equal(shouldRefreshThumb(false, 9500, 10000), false);
});
