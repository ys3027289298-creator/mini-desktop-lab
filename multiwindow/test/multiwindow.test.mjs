
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWindowManager, mergeState } from '../src/multiwindow.mjs';

test('创建窗口', () => {
  assert.equal(createWindowManager().create('a').ok, true);
});
test('重复创建被拒', () => {
  const m = createWindowManager();
  m.create('a');
  assert.equal(m.create('a').reason, 'exists');
});
test('子窗口记录父', () => {
  const m = createWindowManager();
  m.create('p');
  m.create('c', { parent: 'p' });
  assert.deepEqual(m.get('p').children, ['c']);
});
test('关父连带关子', () => {
  const m = createWindowManager();
  m.create('p');
  m.create('c', { parent: 'p' });
  assert.deepEqual(m.close('p').closed.sort(), ['c', 'p']);
});
test('关不存在的窗口报错', () => {
  assert.equal(createWindowManager().close('x').reason, 'not_found');
});
test('广播排除自己', () => {
  const m = createWindowManager();
  m.create('a'); m.create('b'); m.create('c');
  const r = m.broadcast({ type: 'x' }, { except: 'a' });
  assert.equal(r.sent, 2);
  assert.ok(!r.to.includes('a'));
});

test('新版本可合并', () => {
  const r = mergeState({ version: 1, a: 1 }, { version: 2, b: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.state.b, 2);
});
test('旧版本被拒', () => {
  assert.equal(mergeState({ version: 5 }, { version: 3 }).reason, 'stale');
});
test('同版本被拒', () => {
  assert.equal(mergeState({ version: 3 }, { version: 3 }).reason, 'stale');
});
test('缺版本号被拒', () => {
  assert.equal(mergeState({ version: 1 }, { a: 1 }).reason, 'bad_payload');
});
