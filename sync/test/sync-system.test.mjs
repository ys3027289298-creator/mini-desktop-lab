
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE, createSyncState, queue, startUpload, uploadSucceeded, uploadFailed,
  serverAck, isSynced, displayStatus, aggregateStatus,
} from '../src/status.mjs';
import {
  detectConflict, conflictMode, conflictKey, chooseStrategy, compareStrategies, MODE,
} from '../src/conflict.mjs';
import {
  createFile, renameLocal, applyRename, resolveConflict, applyResolution,
  resolutionId, ingestUpload,
} from '../src/identity.mjs';

// ── 状态：本地发送成功 ≠ 已同步 ────────────────────────────────────────────

test('本地发送成功只到 sent，不是已同步', () => {
  let s = queue(createSyncState('f1'), { localRev: 1, localHash: 'h1' });
  s = startUpload(s);
  s = uploadSucceeded(s);
  assert.equal(s.stage, STAGE.SENT);
  assert.equal(isSynced(s), false);
  assert.equal(displayStatus(s), 'awaiting-server-ack');
});

test('服务端确认收到并落盘才算已同步', () => {
  let s = queue(createSyncState('f1'), { localRev: 1, localHash: 'h1' });
  s = startUpload(s);
  s = uploadSucceeded(s);
  s = serverAck(s, { serverRev: 1, serverHash: 'h1' });
  assert.equal(s.stage, STAGE.SYNCED);
  assert.equal(isSynced(s), true);
  assert.equal(displayStatus(s), 'synced');
});

test('确认摘要与本地不一致视为失败，不报已同步', () => {
  let s = queue(createSyncState('f1'), { localRev: 1, localHash: 'h1' });
  s = startUpload(s);
  s = uploadSucceeded(s);
  s = serverAck(s, { serverRev: 1, serverHash: 'h2' });
  assert.equal(s.stage, STAGE.FAILED);
  assert.equal(isSynced(s), false);
  assert.equal(s.reason, 'ack_hash_mismatch');
});

test('缺版本号或摘要的确认不成立', () => {
  let s = queue(createSyncState('f1'), { localRev: 1, localHash: 'h1' });
  s = startUpload(s);
  s = uploadSucceeded(s);
  s = serverAck(s, { serverRev: 0, serverHash: 'h1' });
  assert.equal(isSynced(s), false);
  assert.equal(s.reason, 'bad_ack');
});

test('上传失败可重试且不算已同步', () => {
  let s = queue(createSyncState('f1'), { localRev: 1, localHash: 'h1' });
  s = startUpload(s);
  s = uploadFailed(s);
  assert.equal(s.stage, STAGE.FAILED);
  assert.equal(isSynced(s), false);
});

test('总状态：任何文件未确认落盘就仍显示同步中', () => {
  const acked = serverAck(uploadSucceeded(startUpload(queue(createSyncState('a'), { localRev: 1, localHash: 'h' }))), { serverRev: 1, serverHash: 'h' });
  const sent = uploadSucceeded(startUpload(queue(createSyncState('b'), { localRev: 1, localHash: 'h' })));
  assert.equal(aggregateStatus([acked, sent]).status, 'syncing');
  assert.equal(aggregateStatus([acked, acked]).status, 'synced');
  assert.equal(aggregateStatus([acked], { conflicts: [{}] }).status, 'conflict');
});

// ── 冲突：按版本号 + 摘要，不按时间 ────────────────────────────────────────

const base = { rev: 3, hash: 'base' };

test('两边都推进且摘要不同才是真冲突', () => {
  const r = detectConflict({ rev: 4, hash: 'a', mtime: 100 }, { rev: 5, hash: 'b', mtime: 999 }, base);
  assert.equal(r.conflict, true);
  assert.equal(r.reason, 'both_advanced');
});

test('两边推进但摘要相同不算冲突', () => {
  const r = detectConflict({ rev: 4, hash: 'same' }, { rev: 5, hash: 'same' }, base);
  assert.equal(r.conflict, false);
  assert.equal(r.winner, 'same');
  assert.equal(r.resolved.hash, 'same');
});

test('只有一边推进不冲突', () => {
  assert.equal(detectConflict({ rev: 4, hash: 'a' }, base, base).winner, 'local');
  assert.equal(detectConflict(base, { rev: 4, hash: 'a' }, base).winner, 'remote');
});

test('修改时间差很大也不改变按版本得出的冲突结论', () => {
  const r = detectConflict(
    { rev: 4, hash: 'a', mtime: 1_000 },
    { rev: 4, hash: 'b', mtime: 9_999_999 },
    base, { collaborators: 3 },
  );
  assert.equal(r.conflict, true);
  assert.equal(r.newerByMtime, undefined); // 多人模式不按时间
});

test('单人文件仍判冲突，时间只作提示', () => {
  const r = detectConflict(
    { rev: 4, hash: 'a', mtime: 100 },
    { rev: 4, hash: 'b', mtime: 200 },
    base, { collaborators: 1 },
  );
  assert.equal(r.conflict, true);
  assert.equal(r.mode, MODE.SINGLE);
  assert.equal(r.newerByMtime, 'remote');
});

test('协作人数决定判定键', () => {
  assert.equal(conflictMode(1), MODE.SINGLE);
  assert.equal(conflictMode(2), MODE.MULTI);
  assert.deepEqual(conflictKey({ id: 'f' }, { collaborators: 2 }).fields, ['rev', 'hash']);
  assert.deepEqual(conflictKey({ id: 'f' }, { collaborators: 1 }).fields, ['hash']);
});

test('按协作频率选策略：多人走版本，单人可走时间', () => {
  assert.equal(chooseStrategy({ collaborators: 2 }).strategy, 'version');
  assert.equal(chooseStrategy({ collaborators: 1, collaborationFrequency: 0.2 }).strategy, 'version');
  assert.equal(chooseStrategy({ collaborators: 1 }).strategy, 'mtime');
});

test('版本号缺失不判冲突，返回错误', () => {
  const r = detectConflict({ rev: null, hash: 'a' }, { rev: 2, hash: 'b' }, base);
  assert.equal(r.conflict, false);
  assert.equal(r.error, 'bad_revision');
});

test('同一冲突判定两次结果完全相同（确定性）', () => {
  const l = { rev: 4, hash: 'a', mtime: 100 };
  const r = { rev: 5, hash: 'b', mtime: 900 };
  const one = detectConflict(l, r, base, { collaborators: 2, fileId: 'f' });
  const two = detectConflict(l, r, base, { collaborators: 2, fileId: 'f' });
  assert.deepEqual(one, two);
});

test('先到先得与后写覆盖按两项指标排序', () => {
  const rows = compareStrategies({ conflictRate: 0.28, userNoticed: 0.03 });
  assert.equal(rows.length, 2);
  assert.ok(rows[0].score <= rows[1].score);
  assert.ok(rows.every((r) => r.lostWork === true));
});

// ── 身份：改名与冲突结果都是同一文件的新修订 ──────────────────────────────

test('改名同步不改身份：记录数不变', () => {
  const f = createFile({ fileId: 'f1', path: '/a.txt', rev: 2, hash: 'h' });
  const recs = [{ fileId: 'f1', path: '/a.txt', rev: 2, hash: 'h' }];
  const op = renameLocal(f, '/b.txt');
  assert.equal(op.fileId, 'f1');
  const r = applyRename(recs, op);
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].path, '/b.txt');
  assert.equal(r.records[0].prevPath, '/a.txt');
  assert.equal(r.renamed, true);
});

test('服务端无此身份时按原 fileId 建记录，不凭路径另立新文件', () => {
  const r = applyRename([], { op: 'rename', fileId: 'f9', fromPath: '/x', toPath: '/y', rev: 1, originId: 'f9' });
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].fileId, 'f9');
  assert.equal(r.records[0].originId, 'f9');
});

test('冲突处理结果带「原本是谁」', () => {
  const c = { conflict: true, fileId: 'f1', localRev: 4, remoteRev: 5, localHash: 'a', remoteHash: 'b' };
  const r = resolveConflict(c, 'keep_both');
  assert.equal(r.ok, true);
  assert.equal(r.originId, 'f1');
  assert.equal(r.originRev, 5);
  assert.equal(r.branch.originId, 'f1');
  assert.equal(r.origins.length, 2);
});

test('同一冲突同一选择重放两次得到同一 resolutionId', () => {
  const c = { conflict: true, fileId: 'f1', localRev: 4, remoteRev: 5, localHash: 'a', remoteHash: 'b' };
  assert.equal(resolutionId(c, 'keep_local'), resolutionId(c, 'keep_local'));
});

test('解决结果应用到同一 origin，重复应用幂等', () => {
  const c = { conflict: true, fileId: 'f1', localRev: 4, remoteRev: 5, localHash: 'a', remoteHash: 'b' };
  const res = resolveConflict(c, 'keep_remote');
  const recs = [{ fileId: 'f1', path: '/a', rev: 5, hash: 'b' }];
  const one = applyResolution(recs, res);
  assert.equal(one.applied, true);
  assert.equal(one.records.length, 1);
  assert.equal(one.records[0].rev, 5);
  const two = applyResolution(one.records, res);
  assert.equal(two.applied, false);
  assert.equal(two.duplicate, true);
  assert.equal(two.records.length, 1);
});

test('keep_both 的分支记录也带 originId，可两次重放不重复', () => {
  const c = { conflict: true, fileId: 'f1', localRev: 4, remoteRev: 5, localHash: 'a', remoteHash: 'b' };
  const res = resolveConflict(c, 'keep_both');
  const one = applyResolution([{ fileId: 'f1', path: '/a', rev: 5, hash: 'b' }], res);
  assert.equal(one.records.length, 2);
  const branch = one.records.find((r) => r.isConflictBranch);
  assert.equal(branch.originId, 'f1');
  const two = applyResolution(one.records, res);
  assert.equal(two.records.length, 2);
});

test('上传按 fileId 去重，不因为路径不同建第二个文件', () => {
  const recs = [{ fileId: 'f1', path: '/a', rev: 1, hash: 'h1' }];
  const r = ingestUpload(recs, { fileId: 'f1', path: '/renamed', rev: 2, hash: 'h2' });
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].path, '/renamed');
  assert.equal(r.updated, true);
});

test('旧修订的同一身份上传被拒，不覆盖新内容', () => {
  const recs = [{ fileId: 'f1', path: '/a', rev: 3, hash: 'h3' }];
  const r = ingestUpload(recs, { fileId: 'f1', path: '/a', rev: 2, hash: 'h2' });
  assert.equal(r.skipped, true);
  assert.equal(r.records[0].hash, 'h3');
});
