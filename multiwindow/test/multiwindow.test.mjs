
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
  m.create('c', { parent: 'p', closePolicy: 'follow' });
  assert.deepEqual(m.get('p').children, ['c']);
});
test('从属必须显式声明：缺策略被拒', () => {
  const m = createWindowManager();
  m.create('p');
  assert.equal(m.create('c', { parent: 'p' }).reason, 'missing_close_policy');
});
test('从属必须显式声明：父不存在被拒', () => {
  const m = createWindowManager();
  assert.equal(m.create('c', { parent: 'ghost', closePolicy: 'follow' }).reason, 'parent_not_found');
});
test('关父连带关子', () => {
  const m = createWindowManager();
  m.create('p');
  m.create('c', { parent: 'p', closePolicy: 'follow' });
  assert.deepEqual(m.close('p').closed.sort(), ['c', 'p']);
});
test('follow 孙窗口随祖父一起关（递归）', () => {
  const m = createWindowManager();
  m.create('main');
  m.create('panel', { parent: 'main', closePolicy: 'follow' });
  m.create('dialog', { parent: 'panel', closePolicy: 'follow' });
  assert.deepEqual(m.close('main').closed.sort(), ['dialog', 'main', 'panel']);
  assert.equal(m.list().length, 0);
});
test('promote 子窗口在父关闭后提升为独立', () => {
  const m = createWindowManager();
  m.create('main');
  m.create('preview', { parent: 'main', closePolicy: 'promote' });
  const r = m.close('main');
  assert.deepEqual(r.closed, ['main']);
  assert.deepEqual(m.list(), ['preview']);
  assert.equal(m.get('preview').parent, null);
});
test('promote 窗口的 follow 子窗口不受祖父关闭影响', () => {
  const m = createWindowManager();
  m.create('main');
  m.create('preview', { parent: 'main', closePolicy: 'promote' });
  m.create('toolbar', { parent: 'preview', closePolicy: 'follow' });
  m.close('main');
  assert.deepEqual(m.list().sort(), ['preview', 'toolbar']);
  // 提升后 preview 是独立窗口，关它才连带 toolbar
  assert.deepEqual(m.close('preview').closed.sort(), ['preview', 'toolbar']);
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

test('退出判据：有保活窗口不退出', () => {
  const m = createWindowManager();
  m.create('main');
  assert.equal(m.shouldQuit(), false);
});
test('退出判据：隐藏辅助窗口不阻止退出', () => {
  const m = createWindowManager();
  m.create('main');
  m.create('helper', { keepsAlive: false });
  m.close('main');
  // 窗口数不为零，但剩下的只是辅助窗口，进程应能退出
  assert.equal(m.list().length, 1);
  assert.equal(m.shouldQuit(), true);
});
test('同一串开关操作重放两次结果一致', () => {
  const replay = () => {
    const m = createWindowManager();
    m.create('main');
    m.create('panel', { parent: 'main', closePolicy: 'follow' });
    m.create('preview', { parent: 'main', closePolicy: 'promote' });
    m.create('helper', { keepsAlive: false });
    m.close('main');
    m.create('dialog', { parent: 'preview', closePolicy: 'follow' });
    m.close('dialog');
    return m.list().sort();
  };
  assert.deepEqual(replay(), replay());
  assert.deepEqual(replay(), ['helper', 'preview']);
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
