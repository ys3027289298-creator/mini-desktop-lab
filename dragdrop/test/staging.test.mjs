import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stagingPath, planStaging, cleanupTargets } from '../src/staging.mjs';

test('暂存路径确定且与 dragId 绑定', () => {
  const p1 = stagingPath('/data/a.png', 'drag-7');
  const p2 = stagingPath('/data/a.png', 'drag-7');
  assert.equal(p1, '/tmp/mini-desktop-drag/drag-7__a.png');
  assert.equal(p1, p2); // 重放走同一路径
});

test('不同 dragId 不共用暂存文件，避免并发拖拽互相覆盖', () => {
  assert.notEqual(stagingPath('/data/a.png', 'drag-7'), stagingPath('/data/a.png', 'drag-8'));
});

test('支持自定义暂存目录并规整尾部斜杠', () => {
  assert.equal(stagingPath('a.png', 'd1', { stagingDir: '/var/tmp/x/' }), '/var/tmp/x/d1__a.png');
});

test('非法输入返回 null', () => {
  assert.equal(stagingPath('', 'd1'), null);
  assert.equal(stagingPath('/a.png', ''), null);
});

test('复制语义：拖暂存副本，结束后清理，原文件不在清理列表', () => {
  const plan = planStaging('/data/important.png', 'drag-7', { semantics: 'copy' });
  assert.equal(plan.semantics, 'copy');
  assert.notEqual(plan.dragPath, plan.sourcePath);
  assert.deepEqual(cleanupTargets(plan), [plan.dragPath]);
  assert.ok(!cleanupTargets(plan).includes('/data/important.png'));
});

test('移动语义：直接给原路径且不自动清理', () => {
  const plan = planStaging('/data/old.png', 'drag-7', { semantics: 'move' });
  assert.equal(plan.dragPath, '/data/old.png');
  assert.equal(plan.cleanupAfterDrop, false);
  assert.deepEqual(cleanupTargets(plan), []);
});

test('桌面即便把拖放当移动，移走的也是暂存副本，原文件保留', () => {
  const plan = planStaging('/data/important.png', 'drag-7', { semantics: 'copy' });
  assert.ok(plan.dragPath.includes('mini-desktop-drag'));
  assert.notEqual(plan.dragPath, '/data/important.png');
});

test('坏输入返回失败计划', () => {
  assert.equal(planStaging('', 'drag-7').ok, false);
});
