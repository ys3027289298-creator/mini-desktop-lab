// 轮转与保留策略（三个结论之二）。
//
// 旧策略（题述故障现场）：所有级别混在一个文件里按大小轮转，单文件 10 MiB、
// 最多 5 个（合计 50 MiB）。崩溃前调试日志刷得极快，10 MiB 几分钟就写满，
// 等用户事后反馈、重启后的新日志再写一轮，崩溃现场已被轮转覆盖。
//
// 新策略按「级别 + 用途」分三层：
//   A. 全量主日志 app.log + app.1..app.(N-1).log：所有级别，大小轮转
//      默认 10 MiB/文件 × 5 个 = 50 MiB 硬上界（沿用题述数值，不随手改）。
//   B. 长期关键日志 errors.log + 轮转世代：只收 warn/error，量小所以时间跨度长，
//      默认 5 MiB/文件 × 3 个 = 15 MiB 上界 —— 错误/警告长期保留。
//   C. 崩溃现场短日志 critical.log：只收关键级别（warn/error/crash），
//      不做大小轮转、不产生世代文件；单文件按「最近 K 条」环形保留
//      （默认 K=500，单行上限 4 KiB → 文件体积上界 K*lineMax = 2 MiB），
//      每次写入原子重写，保证崩溃瞬间最后若干条关键记录一定在盘上。
//   另：crash-scene.log 在显式 crash() 时同步落最近 M 条全级别内存环
//      （默认 M=200，上界 0.8 MiB），给关键级别提供上下文。
//
// 取舍（题述）：记得全则占空间大且可能带隐私；记得少则查不出问题。
// 按级别分——warn/error 长期保留（B + C），debug/info 只在最近一段
// （A 的 50 MiB 滚动窗口 + 内存环 + crash-scene）。

import fs from 'node:fs';
import path from 'node:path';

export const KiB = 1024;
export const MiB = 1024 * KiB;

// —— 三个落地数（代码常量即结论；bench 用实测校准，偏差需 ≤20%）——
export const MAIN_MAX_FILE_BYTES = 10 * MiB; // 主日志单文件 10 MiB
export const MAIN_MAX_FILES = 5;             // 含活动文件共 5 个世代
export const MAIN_LOG_CAP_BYTES = MAIN_MAX_FILE_BYTES * MAIN_MAX_FILES; // 50 MiB

export const ERROR_MAX_FILE_BYTES = 5 * MiB; // 关键级别长期日志单文件 5 MiB
export const ERROR_MAX_FILES = 3;
export const ERROR_LOG_CAP_BYTES = ERROR_MAX_FILE_BYTES * ERROR_MAX_FILES; // 15 MiB

export const CRITICAL_TAIL_ENTRIES = 500;    // 短日志只留最近 500 条关键记录
export const CRITICAL_LINE_MAX_BYTES = 4 * KiB;
export const CRITICAL_LOG_CAP_BYTES = CRITICAL_TAIL_ENTRIES * CRITICAL_LINE_MAX_BYTES; // 2 MiB

export const SCENE_RING_ENTRIES = 200;       // crash-scene 最近 200 条全级别
export const SCENE_LINE_MAX_BYTES = 4 * KiB;
export const SCENE_LOG_CAP_BYTES = SCENE_RING_ENTRIES * SCENE_LINE_MAX_BYTES; // 0.8 MiB

// 诊断包日志部分的保守体积上界（full 档）：
export const FULL_LOG_CAP_BYTES = MAIN_LOG_CAP_BYTES + ERROR_LOG_CAP_BYTES
  + CRITICAL_LOG_CAP_BYTES + SCENE_LOG_CAP_BYTES; // 67.8 MiB

// essential 档只带活动世代 + 短日志：10 + 5 + 2 + 0.8 ≈ 17.8 MiB
export const ESSENTIAL_LOG_CAP_BYTES = MAIN_MAX_FILE_BYTES + ERROR_MAX_FILE_BYTES
  + CRITICAL_LOG_CAP_BYTES + SCENE_LOG_CAP_BYTES;

// minimal 档只带两份短日志：2 + 0.8 = 2.8 MiB
export const MINIMAL_LOG_CAP_BYTES = CRITICAL_LOG_CAP_BYTES + SCENE_LOG_CAP_BYTES;

export const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
export const LONG_TERM_LEVELS = ['warn', 'error'];
export const CRITICAL_LEVELS = ['warn', 'error'];

// 级别 → 保留档位（纯策略，测试与文档共用）。
export function retentionTier(lv) {
  if (lv === 'error' || lv === 'warn') return 'long-term'; // B 轮转 + C 短环
  if (lv === 'info') return 'main-window';                 // A 的滚动窗口
  if (lv === 'debug') return 'recent-only';               // 只在最近一段
  return 'unknown';
}

// 某级别要写哪些落点。
export function sinksForLevel(lv, { criticalLevels = CRITICAL_LEVELS } = {}) {
  const key = criticalLevels.includes(lv);
  return {
    main: true,                       // 全量主日志
    errors: key && LONG_TERM_LEVELS.includes(lv), // 仅 warn/error 进长期分文件
    critical: key,                    // 关键短日志环
  };
}

// 轮转计划闭式式：总上界 = 单文件阈值 × 世代数。参数非法直接抛错（不静默）。
export function rotationPlan({ maxFileBytes, maxFiles } = {}) {
  if (!Number.isInteger(maxFileBytes) || maxFileBytes <= 0) {
    throw new Error('maxFileBytes 必须是正整数字节数');
  }
  if (!Number.isInteger(maxFiles) || maxFiles < 1) {
    throw new Error('maxFiles 必须是 ≥1 的整数');
  }
  return { maxFileBytes, maxFiles, capBytes: maxFileBytes * maxFiles };
}

// 写前判定：当前大小 + 新行字节 > 阈值才轮转（保证每个文件 ≤ 阈值+单行）。
export function shouldRotate(currentBytes, incomingBytes, maxFileBytes) {
  return currentBytes + incomingBytes > maxFileBytes;
}

export function capLineBytes(line, maxBytes = CRITICAL_LINE_MAX_BYTES) {
  const buf = Buffer.from(String(line ?? ''), 'utf8');
  if (buf.length <= maxBytes) return String(line ?? '');
  const cut = buf.subarray(0, Math.max(0, maxBytes - 24));
  return `${cut.toString('utf8')}…[truncated ${buf.length - cut.length}B]`;
}

// 列出某目录下受管日志文件，按收集顺序排序：
// app.log, app.1.log..app.N-1.log, errors.log, errors.1.., critical.log, crash-scene.log
export function listManagedLogFiles(dir, { fs: fsImpl = fs } = {}) {
  let names;
  try {
    names = fsImpl.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  const push = (name, role, generation) => {
    const p = path.join(dir, name);
    let bytes = 0;
    try { bytes = fsImpl.statSync(p).size; } catch { return; }
    out.push({ name, path: p, bytes, role, generation });
  };
  const genOf = (name, base) => {
    const m = new RegExp(`^${base}\\.(\\d+)\\.log$`).exec(name);
    return m ? Number(m[1]) : null;
  };
  for (const base of ['app', 'errors']) {
    const active = `${base}.log`;
    if (names.includes(active)) push(active, base === 'app' ? 'main' : 'errors', 0);
    const gens = names
      .map((n) => ({ n, g: genOf(n, base) }))
      .filter((x) => x.g !== null)
      .sort((a, b) => a.g - b.g);
    for (const { n, g } of gens) push(n, base === 'app' ? 'main-generation' : 'errors-generation', g);
  }
  if (names.includes('critical.log')) push('critical.log', 'critical', 0);
  if (names.includes('crash-scene.log')) push('crash-scene.log', 'scene', 0);
  return out;
}

// 按大小轮转的文件写入器：同步写（崩溃前调用返回即落盘），写错误由上层捕获计数。
export class SizeRotatingWriter {
  constructor({
    dir,
    baseName = 'app',
    maxFileBytes = MAIN_MAX_FILE_BYTES,
    maxFiles = MAIN_MAX_FILES,
    fs: fsImpl = fs,
  } = {}) {
    if (!dir) throw new Error('SizeRotatingWriter 需要 dir');
    rotationPlan({ maxFileBytes, maxFiles });
    this.dir = dir;
    this.baseName = baseName;
    this.maxFileBytes = maxFileBytes;
    this.maxFiles = maxFiles;
    this.fs = fsImpl;
    this.path = path.join(dir, `${baseName}.log`);
    this.size = this.#statSize();
  }

  #statSize() {
    try { return this.fs.statSync(this.path).size; } catch { return 0; }
  }

  #archivePath(i) {
    return path.join(this.dir, `${this.baseName}.${i}.log`);
  }

  // 轮转移位：删最老世代 → 世代号 +1 改名 → 活动文件改名为 .1。
  rotate() {
    const oldest = this.#archivePath(this.maxFiles - 1);
    try { this.fs.rmSync(oldest, { force: true }); } catch { /* 清理失败不阻断新写 */ }
    for (let i = this.maxFiles - 2; i >= 1; i -= 1) {
      const from = this.#archivePath(i);
      const to = this.#archivePath(i + 1);
      try {
        this.fs.renameSync(from, to);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    try {
      this.fs.renameSync(this.path, this.#archivePath(1));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    this.size = 0;
  }

  // line 必须已含结尾换行；返回写入字节数。
  write(line) {
    const buf = Buffer.from(String(line), 'utf8');
    if (shouldRotate(this.size, buf.length, this.maxFileBytes)) this.rotate();
    this.fs.appendFileSync(this.path, buf);
    this.size += buf.length;
    return buf.length;
  }
}

// 关键级别短日志：单文件、不轮转、按最近 K 条环形保留；每次追加后原子重写。
export class CriticalTailWriter {
  constructor({
    dir,
    name = 'critical',
    tailEntries = CRITICAL_TAIL_ENTRIES,
    lineMaxBytes = CRITICAL_LINE_MAX_BYTES,
    fs: fsImpl = fs,
  } = {}) {
    if (!dir) throw new Error('CriticalTailWriter 需要 dir');
    if (!Number.isInteger(tailEntries) || tailEntries <= 0) {
      throw new Error('tailEntries 必须是正整数');
    }
    this.dir = dir;
    this.name = name;
    this.tailEntries = tailEntries;
    this.lineMaxBytes = lineMaxBytes;
    this.fs = fsImpl;
    this.path = path.join(dir, `${name}.log`);
    this.tmpPath = path.join(dir, `${name}.log.tmp`);
    this.lines = [];
    this.#seedFromDisk();
  }

  // 重启后把已有短日志的最后 K 条读回环（文件本身就是 K 条上界）。
  #seedFromDisk() {
    let text;
    try { text = this.fs.readFileSync(this.path, 'utf8'); } catch { return; }
    const existing = text.split('\n').filter((l) => l.length > 0);
    this.lines = existing.slice(-this.tailEntries);
  }

  push(line) {
    this.lines.push(capLineBytes(line, this.lineMaxBytes));
    if (this.lines.length > this.tailEntries) {
      this.lines.splice(0, this.lines.length - this.tailEntries);
    }
    this.flush();
    return this.lines.length;
  }

  // 原子替换：先写 tmp 再 rename，崩溃时要么旧文件要么新文件，不会写半截。
  flush() {
    const body = this.lines.length ? `${this.lines.join('\n')}\n` : '';
    this.fs.writeFileSync(this.tmpPath, body);
    this.fs.renameSync(this.tmpPath, this.path);
  }

  get count() { return this.lines.length; }

  tail(n = this.tailEntries) { return this.lines.slice(-n); }
}

// 崩溃现场快照：把内存环里最后 n 条（已是脱敏后的条目）同步写到 crash-scene.log。
export function writeSceneSnapshot(dir, entries, {
  n = SCENE_RING_ENTRIES,
  lineMaxBytes = SCENE_LINE_MAX_BYTES,
  fs: fsImpl = fs,
} = {}) {
  const lines = entries.slice(-n).map((e) => {
    const meta = (e.meta === undefined || e.meta === null) ? '' : `\t${JSON.stringify(e.meta)}`;
    return capLineBytes(`${e.lv}\t${e.msg}${meta}`, lineMaxBytes);
  });
  const target = path.join(dir, 'crash-scene.log');
  fsImpl.writeFileSync(target, lines.join('\n') + (lines.length ? '\n' : ''));
  return { path: target, lines: lines.length, bytes: Buffer.byteLength(lines.join('\n')) };
}
