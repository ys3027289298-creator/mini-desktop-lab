
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle, LifecycleError } from '../src/lifecycle.mjs';
import { createWindowManager } from '../../window/src/window.mjs';

test('初始计数全零即触发退出回调', () => {
  let exits = 0;
  const lc = createLifecycle({ onExit: () => exits++ });
  lc.evaluate();
  assert.equal(exits, 1);
  assert.equal(lc.exited, true);
  lc.evaluate(); // 只触发一次
  assert.equal(exits, 1);
});

test('开窗口加一、关窗口减一，归零才退出', () => {
  let exits = 0;
  const lc = createLifecycle({ onExit: () => exits++ });
  const main = lc.retain('window', { key: 'main' });
  assert.equal(lc.counts().window, 1);
  const child = lc.retain('window', { key: 'child' });
  assert.equal(lc.total(), 2);
  lc.release(main); // 关掉主窗口，子窗口还在
  assert.equal(exits, 0, '子窗口还开着，进程不能退');
  assert.equal(lc.counts().window, 1);
  lc.release(child);
  assert.equal(exits, 1, '最后一个窗口关闭才退出');
});

test('托盘 token 常驻：关完所有窗口也不退，托盘退出才退', () => {
  let exits = 0;
  const lc = createLifecycle({ onExit: () => exits++ });
  const tray = lc.retain('tray');
  const w = lc.retain('window');
  lc.release(w);
  assert.equal(exits, 0, '托盘还在，应用常驻');
  lc.release(tray); // 托盘菜单「退出」→ 销毁托盘
  assert.equal(exits, 1);
});

test('后台任务进行中阻止退出，结束后归零退出', () => {
  let exits = 0;
  const lc = createLifecycle({ onExit: () => exits++ });
  const dl = lc.retain('task', { id: 'download-1' });
  const w = lc.retain('window');
  lc.release(w);
  assert.equal(exits, 0);
  lc.release(dl);
  assert.equal(exits, 1);
});

test('三类混合：任意一类还有 token 都不退', () => {
  const lc = createLifecycle({ onExit: () => {} });
  const tokens = [lc.retain('window'), lc.retain('tray'), lc.retain('task')];
  for (const t of tokens.slice(0, 2)) lc.release(t);
  assert.equal(lc.total(), 1);
  assert.equal(lc.score(), 1);
  assert.equal(lc.exited, false);
  lc.release(tokens[2]);
  assert.equal(lc.exited, true);
});

test('重复释放抛错（防止 close 事件双发）', () => {
  const lc = createLifecycle();
  const t = lc.retain('window');
  lc.release(t);
  assert.throws(() => lc.release(t), LifecycleError);
});

test('释放未知 token 抛错', () => {
  const lc = createLifecycle();
  assert.throws(() => lc.release('tok-nope'), LifecycleError);
});

test('未知类别拒绝', () => {
  const lc = createLifecycle();
  assert.throws(() => lc.retain('dialog'), /unknown lifecycle category/);
});

test('退出后再 retain 抛错', () => {
  const lc = createLifecycle();
  lc.quit();
  assert.throws(() => lc.retain('window'), /quit/);
});

test('quit 释放全部引用并触发退出', () => {
  let exits = 0;
  const lc = createLifecycle({ onExit: () => exits++ });
  lc.retain('window');
  lc.retain('tray');
  lc.retain('task');
  lc.quit();
  assert.equal(exits, 1);
  assert.equal(lc.total(), 0);
  assert.equal(lc.tokenCount(), 0);
});

test('attachWindowManager 端到端复现主窗口关闭场景', () => {
  let exits = 0;
  const lc = createLifecycle({ onExit: () => exits++ });
  const wm = lc.attachWindowManager(createWindowManager());
  wm.open('main', () => ({ id: 'main' }));
  wm.open('child-1', () => ({ id: 'child' }));
  assert.equal(lc.counts().window, 2);
  // 用户关掉主窗口
  assert.equal(wm.close('main'), true);
  assert.equal(exits, 0);
  assert.equal(wm.has('child-1'), true);
  // 关掉最后一个子窗口
  wm.close('child-1');
  assert.equal(exits, 1);
});

test('attachWindowManager 同 key 去重不误加引用，关闭后可重开', () => {
  const lc = createLifecycle();
  const wm = lc.attachWindowManager(createWindowManager());
  const a = wm.open('main', () => ({ id: 1 }));
  const b = wm.open('main', () => ({ id: 2 }));
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(lc.counts().window, 1);
  wm.close('main');
  assert.equal(lc.counts().window, 0);
  const c = wm.open('main', () => ({ id: 3 }));
  assert.equal(c.created, true);
  assert.equal(lc.counts().window, 1);
});
