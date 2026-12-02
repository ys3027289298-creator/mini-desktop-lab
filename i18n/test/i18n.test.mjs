
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocale, translate, widthBudget, isRTL } from '../src/i18n.mjs';

const supported = ['en', 'zh-CN', 'de', 'fr'];

test('精确匹配', () => {
  assert.equal(resolveLocale('de', supported), 'de');
});
test('下划线转连字符', () => {
  assert.equal(resolveLocale('zh_CN', supported), 'zh-CN');
});
test('按基语言匹配', () => {
  assert.equal(resolveLocale('de-AT', supported), 'de');
});
test('不认识退回第一个', () => {
  assert.equal(resolveLocale('ko', supported), 'en');
});
test('空输入退回第一个', () => {
  assert.equal(resolveLocale('', supported), 'en');
});

const bundles = {
  'zh-CN': { hi: '你好' },
  en: { hi: 'Hi', only: 'Only' },
};
test('精确命中', () => {
  assert.equal(translate(bundles, 'zh-CN', 'hi'), '你好');
});
test('回退到基语言', () => {
  assert.equal(translate(bundles, 'zh', 'hi'), 'Hi');
});
test('回退到默认', () => {
  assert.equal(translate(bundles, 'de', 'only'), 'Only');
});
test('全缺返回键名', () => {
  assert.equal(translate(bundles, 'de', 'nope'), 'nope');
});

test('德语需要更多宽度', () => {
  assert.ok(widthBudget(100, 'de') > 100);
});
test('中文更省', () => {
  assert.ok(widthBudget(100, 'zh-CN') < 100);
});
test('未知语言不放大', () => {
  assert.equal(widthBudget(100, 'eo'), 100);
});

test('阿拉伯语是 RTL', () => {
  assert.equal(isRTL('ar-SA'), true);
});
test('英语不是 RTL', () => {
  assert.equal(isRTL('en'), false);
});
