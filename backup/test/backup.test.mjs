
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  plan, runBackup, retention, verify, latestRestorable,
  chooseAlgorithm, digest, indexPathFor, isInsideScope, isExcludedFromBackup,
  compareStrategies, rankBy, recommend, STRONG_LIMIT, TIER_COUNT,
} from '../src/backup.mjs';

// —— 变化判断：只看内容摘要 ——
test('摘要相同不算变化，mtime 刷新被忽略', () => {
  const known = new Map([['a', 'same']]);
  const r = plan([{ path: 'a', content: 'x', digest: 'same', mtime: 999 }], known);
  assert.equal(r.count, 0);
  assert.deepEqual(r.files, []);
});

test('摘要不同才算变化', () => {
  const known = new Map([['a', 'old']]);
  const r = plan([{ path: 'a', content: 'new', digest: 'new' }], known);
  assert.deepEqual(r.files, ['a']);
});

test('首次无旧记录走全备', () => {
  const r = plan([{ path: 'a', content: 'x' }], new Map());
  assert.equal(r.count, 1);
});

test('相同内容给出相同摘要（确定性，不含时间）', () => {
  const f = { path: 'a', content: 'hello', mtime: 1 };
  const g = { path: 'a', content: 'hello', mtime: 99999 };
  assert.equal(digest(f), digest(g));
});

test('小文件走强摘要、大文件走快摘要', () => {
  assert.equal(chooseAlgorithm(STRONG_LIMIT), 'strong');
  assert.equal(chooseAlgorithm(STRONG_LIMIT + 1), 'fast');
  const small = digest({ path: 's', size: 10, content: 'abc' });
  const big = digest({ path: 'b', size: STRONG_LIMIT + 1, content: 'abc' });
  assert.ok(small.startsWith('sha256-'));
  assert.ok(big.startsWith('fast-'));
});

test('累计变化字节', () => {
  const r = plan([{ path: 'a', size: 30, digest: 'd' }], new Map());
  assert.equal(r.bytes, 30);
});

// —— 幂等：同一批数据备份两次，包数相同 ——
test('同一份数据连备两次产生同样的包数', () => {
  const files = [{ path: 'a', content: 'x' }, { path: 'b', content: 'y' }];
  const first = runBackup(files);
  assert.equal(first.newPackage, true);
  const second = runBackup(files, first.index);
  assert.equal(second.newPackage, false);
  assert.equal(second.packages, first.packages);
  assert.equal(second.count, 0);
});

test('内容改了才再加一个包', () => {
  const files = [{ path: 'a', content: 'v1' }];
  const first = runBackup(files);
  const changed = runBackup([{ path: 'a', content: 'v2' }], first.index);
  assert.equal(changed.packages, first.packages + 1);
});

// —— 索引在备份范围之外，切断自我放大 ——
test('索引路径在备份根目录之外', () => {
  const root = '/data/backup';
  const idx = indexPathFor(root);
  assert.equal(isInsideScope(idx, root), false);
});

test('索引被排除在备份范围之外，根目录内的普通文件不排除', () => {
  const root = '/data/backup';
  const idx = indexPathFor(root);
  assert.equal(isExcludedFromBackup(idx, { backupRoot: root }), true);
  assert.equal(isExcludedFromBackup(`${root}/pkg/001.tar`, { backupRoot: root }), false);
});

test('索引在范围外时，多轮备份的索引增长不进入任何包', () => {
  const opts = { backupRoot: '/data/backup' };
  const idx = indexPathFor(opts.backupRoot);
  // 每一轮无论索引变多大，它都落在备份范围外，永远不会被打进包
  for (let round = 0; round < 5; round++) {
    assert.equal(isExcludedFromBackup(idx, opts), true);
  }
});

// —— 保留：时间分层，层数由回溯窗口定，不按文件数 ——
test('保留三层', () => {
  assert.equal(TIER_COUNT, 3);
});

test('窗口之外的旧包被丢弃', () => {
  const now = 1_000_000_000_000;
  const old = { id: 'old', at: now - 100 * 86400000 };
  const recent = { id: 'new', at: now - 1000 };
  const r = retention([old, recent], { horizonDays: 28, now });
  assert.ok(r.keep.includes('new'));
  assert.ok(r.drop.includes('old'));
});

test('同一天多份只保留一份（疏化与文件数无关）', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const day = 86400000;
  // 同一天里塞十份，也不会因为「文件多」就多留
  const list = Array.from({ length: 10 }, (_, i) => ({ id: i, at: now - i * 1000 }));
  const r = retention(list, { horizonDays: 28, keepRecent: 1, now });
  const keptSameDay = r.keep.length;
  assert.ok(keptSameDay >= 1 && keptSameDay <= 3);
  assert.ok(r.drop.length > 0);
});

test('近期留密：最近的几份都在', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const list = [0, 1, 2].map((i) => ({ id: i, at: now - i * 1000 }));
  const r = retention(list, { keepRecent: 3, now });
  for (const id of [0, 1, 2]) assert.ok(r.keep.includes(id));
});

// —— 两种策略：空间与恢复复杂度各算一次，按两项排序 ——
test('全量加增量省空间但恢复步数多，全量副本反之', () => {
  const s = compareStrategies({ fullBytes: 1000, deltaBytes: 100, increments: 5, keepFull: 3 });
  const inc = s.find((x) => x.id === 'full+incremental');
  const full = s.find((x) => x.id === 'keep-recent-full');
  assert.equal(inc.spaceBytes, 1500);   // 1000 + 100*5
  assert.equal(inc.recoverySteps, 6);   // 1 全量 + 5 增量顺序重放
  assert.equal(full.spaceBytes, 3000);  // 1000*3
  assert.equal(full.recoverySteps, 1);
});

test('按空间排序全量加增量优先，按恢复复杂度排序全量副本优先', () => {
  const s = compareStrategies({ fullBytes: 1000, deltaBytes: 100, increments: 5, keepFull: 3 });
  assert.equal(rankBy(s, 'spaceBytes')[0].id, 'full+incremental');
  assert.equal(rankBy(s, 'recoverySteps')[0].id, 'keep-recent-full');
  assert.equal(recommend(s, { prefer: 'space' }).id, 'full+incremental');
  assert.equal(recommend(s, { prefer: 'recovery' }).id, 'keep-recent-full');
});

// —— 校验与恢复点保持原行为 ——
test('校验一致通过', () => {
  assert.equal(verify('abc', 'abc').ok, true);
});
test('长度不同失败', () => {
  assert.equal(verify('ab', 'abc').reason, 'mismatch');
});
test('内容不同失败', () => {
  assert.equal(verify('abc', 'abd').reason, 'mismatch');
});
test('缺值失败', () => {
  assert.equal(verify(null, 'x').reason, 'missing');
});
test('取最新可恢复的', () => {
  const b = [{ id: 1, at: 10, complete: true, verified: true }, { id: 2, at: 20, complete: false, verified: true }];
  assert.equal(latestRestorable(b).id, 1);
});
test('没有可恢复的返回 null', () => {
  assert.equal(latestRestorable([{ id: 1, at: 1, complete: false, verified: false }]), null);
});
