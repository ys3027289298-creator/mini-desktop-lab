// 确定性重放：把「同一段运行过程」写成固定事件脚本，测试与 bench 共用，
// 保证两次重放产出的日志条数/文件清单完全一致（题述硬性验收）。
// 脚本不读墙钟、不用随机数（种子化 PRNG 仅用于决定填充长度，且种子固定），
// 时钟是自增的确定性序列；每个重放使用独立临时目录。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from './logging.mjs';
import { mulberry32 } from './collection.mjs';
import {
  CRITICAL_TAIL_ENTRIES,
  MAIN_MAX_FILE_BYTES,
  MAIN_MAX_FILES,
  ERROR_MAX_FILE_BYTES,
  ERROR_MAX_FILES,
} from './rotation.mjs';

export const REPLAY_SEED = 20261203;
export const REPLAY_T0 = Date.UTC(2026, 11, 3, 2, 0, 0); // 2026-12-03T02:00:00Z

// 固定脚本的事件计数（生产量级由 bench 调大；测试用小值）。
export const DEFAULT_SCRIPT = {
  debugCount: 2000,
  warnEvery: 100,
  errorEvery: 500,
  padBytes: 120, // 每条 debug 消息的填充长度，用来逼近真实调试日志速率
};

function countLines(text) {
  if (!text) return 0;
  return text.split('\n').filter((l) => l.length > 0).length;
}

function hashText(text) {
  // 轻量确定性 FNV-1a，仅用于内容一致性比对
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// 在 dir 上跑一遍固定脚本，返回可比对的计数摘要。
export function runLoggingReplay({
  dir,
  seed = REPLAY_SEED,
  t0 = REPLAY_T0,
  debugCount = DEFAULT_SCRIPT.debugCount,
  warnEvery = DEFAULT_SCRIPT.warnEvery,
  errorEvery = DEFAULT_SCRIPT.errorEvery,
  padBytes = DEFAULT_SCRIPT.padBytes,
  criticalTailEntries = CRITICAL_TAIL_ENTRIES,
  mainMaxFileBytes = MAIN_MAX_FILE_BYTES,
  mainMaxFiles = MAIN_MAX_FILES,
  errorMaxFileBytes = ERROR_MAX_FILE_BYTES,
  errorMaxFiles = ERROR_MAX_FILES,
  fs: fsImpl = fs,
} = {}) {
  if (!dir) throw new Error('runLoggingReplay 需要 dir');
  const rnd = mulberry32(seed);
  let clock = t0;
  const now = () => { clock += 1000 + Math.floor(rnd() * 50); return clock; };

  const logger = createLogger({
    level: 'debug', // 重放要包含 debug 洪泛
    maxEntries: 10_000,
    now,
    logDir: dir,
    criticalTailEntries,
    mainMaxFileBytes,
    mainMaxFiles,
    errorMaxFileBytes,
    errorMaxFiles,
    reportStderr: false,
    fs: fsImpl,
  });

  const byLevel = { debug: 0, info: 0, warn: 0, error: 0 };
  const count = (lv) => { byLevel[lv] += 1; };

  logger.info('app starting', { version: '1.0.0', pid: 4242 }); count('info');
  logger.info('config loaded', { theme: 'dark', language: 'zh-CN' }); count('info');
  // 一条直接把请求体打进日志的反例：必须在入口被脱敏。
  logger.debug('POST /login body={"username":"alice","password":"hunter2"}'); count('debug');
  logger.info('auth header Authorization: Bearer eyJabc.def.ghi'); count('info');

  for (let i = 0; i < debugCount; i += 1) {
    const pad = 'x'.repeat(padBytes);
    logger.debug(`trace step ${i} ${pad}`);
    count('debug');
    if (i % warnEvery === warnEvery - 1) {
      logger.warn(`slow query took ${1200 + (i % 500)}ms at step ${i}`, { sql: 'SELECT * FROM t', user: 'alice' });
      count('warn');
    }
    if (i % errorEvery === errorEvery - 1) {
      // 元数据里带令牌/密码，验证结构化脱敏
      logger.error(`request failed at step ${i}`, {
        url: '/api/orders', password: 'p@ssw0rd', token: `tok_${i}`, retries: 3,
      });
      count('error');
    }
  }

  // 崩溃前的关键序列 + 崩溃标记（必须出现在关键短日志末尾）。
  logger.warn('disk usage 92%', { freeBytes: 123456 }); count('warn');
  logger.error('uncaught exception: TypeError: cannot read properties of undefined', { code: 'E_TYPE' }); count('error');
  logger.crash('fatal boom before exit', { signal: null, code: 'EBOOM' }); count('error');
  logger.info('crash handler finished flush'); count('info');

  logger.close();

  // 盘点产物
  const fileSummaries = [];
  const names = fsImpl.readdirSync(dir).sort();
  let totalBytes = 0;
  const contentHashes = {};
  for (const name of names) {
    const p = path.join(dir, name);
    let st;
    try { st = fsImpl.statSync(p); } catch { continue; }
    if (!st.isFile()) continue;
    const text = fsImpl.readFileSync(p, 'utf8');
    const lines = countLines(text);
    totalBytes += st.size;
    contentHashes[name] = hashText(text);
    fileSummaries.push({ name, bytes: st.size, lines });
  }

  const criticalText = (() => {
    try { return fsImpl.readFileSync(path.join(dir, 'critical.log'), 'utf8'); } catch { return ''; }
  })();
  const sceneText = (() => {
    try { return fsImpl.readFileSync(path.join(dir, 'crash-scene.log'), 'utf8'); } catch { return ''; }
  })();
  const allText = fileSummaries.map((f) => fsImpl.readFileSync(path.join(dir, f.name), 'utf8')).join('\n');

  return {
    dir,
    seed,
    events: Object.values(byLevel).reduce((a, b) => a + b, 0),
    byLevel,
    memoryEntries: logger.entries().length,
    files: fileSummaries,
    fileCount: fileSummaries.length,
    totalBytes,
    contentHashes,
    criticalLines: countLines(criticalText),
    criticalTail: criticalText.split('\n').filter(Boolean).slice(-5),
    crashMarkerInCritical: criticalText.includes('[CRASH] fatal boom before exit'),
    crashMarkerInScene: sceneText.includes('fatal boom before exit'),
    secretLeakHits: ['hunter2', 'p@ssw0rd', 'tok_', 'eyJabc.def.ghi'].filter((s) => allText.includes(s)),
    redactionMarkerPresent: allText.includes('***REDACTED***') || allText.includes('Bearer ***'),
  };
}

// 同参数跑两遍到两个独立临时目录，比对计数与内容哈希。
export function replayTwice(options = {}) {
  const base = options.tmpBase || os.tmpdir();
  const dirA = fs.mkdtempSync(path.join(base, 'log-replay-a-'));
  const dirB = fs.mkdtempSync(path.join(base, 'log-replay-b-'));
  const opts = { ...options };
  delete opts.tmpBase;
  const a = runLoggingReplay({ ...opts, dir: dirA });
  const b = runLoggingReplay({ ...opts, dir: dirB });
  const countKeys = ['events', 'memoryEntries', 'fileCount', 'totalBytes', 'criticalLines', 'crashMarkerInCritical', 'crashMarkerInScene', 'redactionMarkerPresent'];
  const countsEqual = countKeys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
  const fileCountsEqual = JSON.stringify(a.files.map((f) => [f.name, f.lines, f.bytes]))
    === JSON.stringify(b.files.map((f) => [f.name, f.lines, f.bytes]));
  const contentEqual = JSON.stringify(a.contentHashes) === JSON.stringify(b.contentHashes);
  return { a, b, dirA, dirB, countsEqual, fileCountsEqual, contentEqual };
}
