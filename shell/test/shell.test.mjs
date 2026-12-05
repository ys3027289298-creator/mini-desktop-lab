
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { action, allowScheme, fallback, tooLong } from '../src/shell.mjs';

test('打开文件', () => {
  assert.equal(action('open', '/a.txt').cmd, 'open');
});
test('在文件夹中显示', () => {
  assert.equal(action('reveal', '/a.txt').cmd, 'reveal');
});
test('打开链接', () => {
  assert.equal(action('url', 'https://a.com').cmd, 'browse');
});
test('链接协议不符被拒', () => {
  assert.equal(action('url', 'ftp://a.com', { scheme: 'https' }).reason, 'bad_scheme');
});
test('未知操作被拒', () => {
  assert.equal(action('x', '/a').reason, 'unknown_kind');
});
test('允许的协议', () => {
  assert.equal(allowScheme('https://a.com').ok, true);
});
test('禁止的协议', () => {
  assert.equal(allowScheme('javascript:alert(1)').reason, 'scheme_not_allowed');
});
test('非法链接', () => {
  assert.equal(allowScheme('not a url').reason, 'bad_url');
});
test('文件不存在回退到定位', () => {
  assert.equal(fallback('not_found').action, 'locate');
});
test('无默认程序回退到选择', () => {
  assert.equal(fallback('no_handler').action, 'pick_app');
});
test('其他错误可重试', () => {
  assert.equal(fallback('x').action, 'retry');
});
test('路径过长', () => {
  assert.equal(tooLong('a'.repeat(300)).long, true);
});
test('路径正常', () => {
  assert.equal(tooLong('/a').long, false);
});
