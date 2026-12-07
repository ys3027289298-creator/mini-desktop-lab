
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serialize, next, syncable, pick } from '../src/pasteboard.mjs';

test('序列化包含类型与长度', () => {
  assert.equal(serialize([{ type: 'text', data: 'abc' }]), 'text:3');
});
test('多个条目用竖线分隔', () => {
  assert.equal(serialize([{ type: 'a', data: '1' }, { type: 'b', data: '22' }]), 'a:1|b:2');
});
test('序列号递增', () => {
  assert.equal(next(5), 6);
});
test('敏感条目不同步', () => {
  assert.equal(syncable({ sensitive: true }).reason, 'sensitive');
});
test('关闭同步时不同步', () => {
  assert.equal(syncable({}, { allowSync: false }).reason, 'sync_disabled');
});
test('普通条目可同步', () => {
  assert.equal(syncable({}).sync, true);
});
test('按优先级取类型', () => {
  const e = { types: { 'text/html': '<b>a</b>', 'text/plain': 'a' } };
  assert.equal(pick(e, ['text/plain']).data, 'a');
});
test('没有可用类型返回空', () => {
  assert.equal(pick({ types: {} }, ['image/png']).type, null);
});
