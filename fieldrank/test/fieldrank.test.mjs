
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readFieldType, candidateClass, buildCoeffs, monotonic, rank, digitAheadOfHan,
} from '../src/fieldrank.mjs';

// 表单实际输入分布：金额框里 95% 是数字，文本框里只有 5%
const stats = {
  text: { digit: 0.05, han: 0.6, latin: 0.3, mixed: 0.05 },
  numeric: { digit: 0.8, han: 0.1, latin: 0.05, mixed: 0.05 },
  amount: { digit: 0.95, han: 0.02, latin: 0.02, mixed: 0.01 },
};

test('decimal 输入模式识别为金额框', () => {
  assert.equal(readFieldType({ type: 'number', inputmode: 'decimal' }), 'amount');
});
test('小数步进的 number 框识别为金额框', () => {
  assert.equal(readFieldType({ type: 'number', step: '0.01' }), 'amount');
});
test('普通 number 框是数值框', () => {
  assert.equal(readFieldType({ type: 'number' }), 'numeric');
});
test('inputmode numeric 与 tel 都是数值框', () => {
  assert.equal(readFieldType({ inputmode: 'numeric' }), 'numeric');
  assert.equal(readFieldType({ type: 'tel' }), 'numeric');
});
test('没有声明类型时按普通文本框', () => {
  assert.equal(readFieldType({}), 'text');
  assert.equal(readFieldType({ type: 'email' }), 'email');
});

test('候选按数字/汉字/拉丁/混合分类', () => {
  assert.equal(candidateClass('128.50'), 'digit');
  assert.equal(candidateClass('报销'), 'han');
  assert.equal(candidateClass('abc'), 'latin');
  assert.equal(candidateClass('a1'), 'mixed');
});

test('文本框系数归一为 1', () => {
  const coeffs = buildCoeffs(stats);
  assert.deepEqual(coeffs.text, { digit: 1, han: 1, latin: 1, mixed: 1 });
});
test('金额框数字系数取最高档', () => {
  const coeffs = buildCoeffs(stats);
  assert.ok(Math.abs(coeffs.amount.digit - 19) < 1e-9);
  assert.ok(coeffs.amount.digit > coeffs.numeric.digit);
  assert.ok(coeffs.numeric.digit > coeffs.text.digit);
});

test('系数偏好沿框类型不反转', () => {
  assert.equal(monotonic(buildCoeffs(stats)).ok, true);
});
test('数字偏好回退时单调性报警', () => {
  const broken = {
    text: { digit: 1, han: 1 },
    numeric: { digit: 4, han: 1 },
    amount: { digit: 2, han: 1 },
  };
  const r = monotonic(broken);
  assert.equal(r.ok, false);
  assert.equal(r.breaks[0].field, 'amount');
});

// 高频汉字候选压着一个长尾金额数字：旧排序数字落在第七页之后（第 35 位）
// 新排序乘上 19 倍类型系数后反超，这正是实验里 2.8 → 0.4 次退格的来源
const candidates = [
  ...Array.from({ length: 35 }, (_, i) => ({ text: `词${i}`, freq: 100 - i })),
  { text: '128.50', freq: 2 },
];

test('旧排序把金额数字压到第一屏之外', () => {
  const legacy = rank(candidates, 'amount', { variant: 'legacy' });
  assert.equal(legacy[35].text, '128.50');
});
test('新排序把金额数字送进第一屏首位', () => {
  const typed = rank(candidates, 'amount', { coeffs: buildCoeffs(stats) });
  assert.equal(typed[0].text, '128.50');
});
test('第一屏数字守在汉字前面', () => {
  const typed = rank(candidates, 'amount', { coeffs: buildCoeffs(stats) });
  assert.equal(digitAheadOfHan(typed).ok, true);
});
test('约束破了守卫能查到数字落在汉字后面', () => {
  const broken = { amount: { digit: 2, han: 1 } };
  const r = rank([{ text: '报销', freq: 100 }, { text: '88.00', freq: 50 }], 'amount', { coeffs: broken });
  const guard = digitAheadOfHan(r);
  assert.equal(guard.ok, false);
  assert.equal(guard.reason, 'digit-behind-han');
});
test('数字彻底掉队时报告第一屏没有数字', () => {
  const broken = { amount: { digit: 0.001, han: 1 } };
  const r = rank(candidates, 'amount', { coeffs: broken });
  assert.equal(digitAheadOfHan(r).reason, 'digit-not-on-first-screen');
});
test('文本框里新旧排序结果一致', () => {
  const legacy = rank(candidates, 'text', { variant: 'legacy' }).map((c) => c.text);
  const typed = rank(candidates, 'text', { coeffs: buildCoeffs(stats) }).map((c) => c.text);
  assert.deepEqual(typed, legacy);
});
