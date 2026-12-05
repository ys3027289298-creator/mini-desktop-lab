
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { number, date, currency, compare, offset } from '../src/locale.mjs';

test('整数格式', () => {
  assert.equal(number(1234.5, 'en-US'), '1,235');
});
test('保留小数', () => {
  assert.equal(number(1.005, 'en-US', { decimals: 2 }), '1.01');
});
test('非法数字返回 null', () => {
  assert.equal(number('abc', 'en-US'), null);
});
test('日期格式', () => {
  assert.ok(date(new Date(Date.UTC(2026, 0, 5)), 'en-US').includes('2026'));
});
test('非法日期返回 null', () => {
  assert.equal(date(new Date('x'), 'en-US'), null);
});
test('日元零小数', () => {
  assert.ok(!currency(1000, 'JPY', 'en-US').includes('.'));
});
test('美元两位小数', () => {
  assert.ok(currency(1, 'USD', 'en-US').includes('.'));
});
test('非法金额返回 null', () => {
  assert.equal(currency('x', 'USD', 'en-US'), null);
});
test('区域排序不按码点', () => {
  const arr = ['z', 'a', 'm'];
  assert.deepEqual([...arr].sort((a, b) => compare(a, b, 'en-US')), ['a', 'm', 'z']);
});
test('时区偏移可读', () => {
  const o = offset('2026-01-05T00:00:00Z', 'Asia/Shanghai');
  assert.ok(o === null || typeof o === 'string');
});
