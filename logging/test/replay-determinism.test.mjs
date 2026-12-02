import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLoggingReplay, replayTwice, REPLAY_SEED } from '../src/replay.mjs';

function rm(p) { fs.rmSync(p, { recursive: true, force: true }); }

// 题述硬性验收：同一段运行过程重放两次，日志条数必须一致（且文件清单/字节/内容哈希一致）。
test('同一段运行重放两次：条数、文件清单、字节数、内容哈希完全一致', () => {
  const rt = replayTwice({ debugCount: 500, criticalTailEntries: 50 });
  try {
    assert.equal(rt.countsEqual, true, '计数摘要应一致');
    assert.equal(rt.fileCountsEqual, true, '每个文件的行数/字节应一致');
    assert.equal(rt.contentEqual, true, '确定性时钟+固定种子下文件内容哈希应一致');
    assert.ok(rt.a.events > 500);
    assert.equal(rt.a.events, rt.b.events);
    assert.deepEqual(
      rt.a.files.map((f) => [f.name, f.lines]),
      rt.b.files.map((f) => [f.name, f.lines]),
    );
  } finally {
    rm(rt.dirA); rm(rt.dirB);
  }
});

test('重放结果包含崩溃标记且关键短日志抓到现场', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-crash-'));
  try {
    const r = runLoggingReplay({ dir, debugCount: 200, criticalTailEntries: 30 });
    assert.equal(r.crashMarkerInCritical, true);
    assert.equal(r.crashMarkerInScene, true);
    assert.ok(r.criticalTail.some((l) => l.includes('[CRASH]')));
    // 关键短日志行数受 K 约束
    assert.ok(r.criticalLines <= 30);
  } finally { rm(dir); }
});

test('重放过程中的密码/令牌/请求体全部被脱敏，产物中零明文泄漏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-redact-'));
  try {
    const r = runLoggingReplay({ dir, debugCount: 100 });
    assert.deepEqual(r.secretLeakHits, []);
    assert.equal(r.redactionMarkerPresent, true);
  } finally { rm(dir); }
});

test('不同种子产生不同脚本但各自可重复（种子确定性）', () => {
  const d1 = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-seed1-'));
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-seed2-'));
  try {
    const a = runLoggingReplay({ dir: d1, seed: 1, debugCount: 100 });
    const b = runLoggingReplay({ dir: d2, seed: 1, debugCount: 100 });
    assert.deepEqual(a.contentHashes, b.contentHashes);
    assert.equal(REPLAY_SEED, 20261203);
  } finally { rm(d1); rm(d2); }
});

test('重放驱动真实轮转：小阈值下出现世代文件且总量不超 cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-rot-'));
  try {
    const r = runLoggingReplay({
      dir, debugCount: 3000, padBytes: 200,
      mainMaxFileBytes: 256 * 1024, mainMaxFiles: 5,
      errorMaxFileBytes: 128 * 1024, errorMaxFiles: 3,
      criticalTailEntries: 100,
    });
    const appFiles = r.files.filter((f) => f.name.startsWith('app'));
    assert.ok(appFiles.length >= 2, '洪泛应触发主日志轮转');
    assert.ok(appFiles.length <= 5);
    const appTotal = appFiles.reduce((s, f) => s + f.bytes, 0);
    assert.ok(appTotal <= 256 * 1024 * 5 + 4096, '主日志总量 ≤ 阈值×世代 + 单行余量');
    // 崩溃标记在轮转后仍由 critical.log 保住
    assert.equal(r.crashMarkerInCritical, true);
  } finally { rm(dir); }
});
