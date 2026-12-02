// 本地日志：级别过滤、内存环、统一脱敏、文件轮转、关键级短日志、崩溃现场。
//
// 设计对应反馈中的三个根因：
//   1) 不再默认写安装目录：createDesktopLogger 用 paths.resolveLogDir
//      定位到系统保证可写的用户数据目录，失败有兜底且显式上报（不静默吞错）；
//   2) 大小轮转之外，warn/error 另落一份不按大小轮转的最近 K 条短日志
//      （CriticalTailWriter），debug 洪泛冲不掉崩溃现场；
//   3) 导出诊断包在 diagnostics.mjs（界面「导出诊断包」按钮的后端入口）。
// 脱敏在 log() 入口统一完成，内存环/快照/文件/诊断包看到的都是脱敏后内容。

import fs from 'node:fs';
import { redact, redactValue } from './redact.mjs';
import {
  SizeRotatingWriter,
  CriticalTailWriter,
  sinksForLevel,
  writeSceneSnapshot,
  MAIN_MAX_FILE_BYTES,
  MAIN_MAX_FILES,
  ERROR_MAX_FILE_BYTES,
  ERROR_MAX_FILES,
  CRITICAL_TAIL_ENTRIES,
  SCENE_RING_ENTRIES,
  listManagedLogFiles,
} from './rotation.mjs';
import { resolveLogDir, APP_NAME_DEFAULT } from './paths.mjs';

export { redact, redactValue, redactConfig, REDACTED, isSensitiveKey } from './redact.mjs';
export {
  rotationPlan, shouldRotate, SizeRotatingWriter, CriticalTailWriter,
  listManagedLogFiles, writeSceneSnapshot, retentionTier, sinksForLevel,
  MAIN_MAX_FILE_BYTES, MAIN_MAX_FILES, MAIN_LOG_CAP_BYTES,
  ERROR_MAX_FILE_BYTES, ERROR_MAX_FILES, ERROR_LOG_CAP_BYTES,
  CRITICAL_TAIL_ENTRIES, CRITICAL_LOG_CAP_BYTES,
  SCENE_RING_ENTRIES, SCENE_LOG_CAP_BYTES,
  FULL_LOG_CAP_BYTES, ESSENTIAL_LOG_CAP_BYTES, MINIMAL_LOG_CAP_BYTES,
} from './rotation.mjs';
export { resolveLogDir, defaultLogDir, userDataDir, tempLogDir, looksLikeInstallDir } from './paths.mjs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
export { LEVELS };

// 文件行格式：ISO 时间 [LEVEL] 消息 {meta json}
export function formatEntryLine(e) {
  const ts = typeof e.time === 'number' ? new Date(e.time).toISOString() : String(e.time ?? '');
  const meta = e.meta === null || e.meta === undefined ? '' : ` ${JSON.stringify(e.meta)}`;
  return `${ts} [${String(e.lv).toUpperCase()}] ${e.msg}${meta}\n`;
}

export function createLogger({
  level = 'info',
  maxEntries = 100,
  now = () => Date.now(),
  // 传 logDir 即启用文件落点；不传则保持纯内存（旧行为，测试直接用）。
  logDir = null,
  appName = APP_NAME_DEFAULT,
  mainMaxFileBytes = MAIN_MAX_FILE_BYTES,
  mainMaxFiles = MAIN_MAX_FILES,
  errorMaxFileBytes = ERROR_MAX_FILE_BYTES,
  errorMaxFiles = ERROR_MAX_FILES,
  criticalTailEntries = CRITICAL_TAIL_ENTRIES,
  sceneEntries = SCENE_RING_ENTRIES,
  criticalLevels = ['warn', 'error'],
  enableMain = true,
  enableErrorLog = true,
  enableCritical = true,
  // 写失败回调；默认往 stderr 打一行（限流由调用方？这里每次计数并回调），
  // 绝不允许异常被空 catch 吞掉。
  onWriteError = null,
  reportStderr = true,
  fs: fsImpl = fs,
} = {}) {
  const entries = [];
  let sinks = null;
  let failedWrites = 0;
  const writeErrors = [];
  let lastError = null;
  let crashed = null;

  function reportWriteError(err, sinkName) {
    failedWrites += 1;
    lastError = { sink: sinkName, message: String(err?.message || err), at: now() };
    writeErrors.push(lastError);
    if (onWriteError) {
      try { onWriteError(err, sinkName); } catch { /* 回调自身异常不影响日志主路径 */ }
    } else if (reportStderr) {
      try {
        process.stderr.write(`[logging] ${sinkName} 写入失败（已计数，未静默丢弃）: ${lastError.message}\n`);
      } catch { /* stderr 不可写也无能为力，状态里仍有计数 */ }
    }
  }

  if (logDir) {
    try {
      fsImpl.mkdirSync(logDir, { recursive: true });
      sinks = {
        main: enableMain ? new SizeRotatingWriter({
          dir: logDir, baseName: 'app', maxFileBytes: mainMaxFileBytes, maxFiles: mainMaxFiles, fs: fsImpl,
        }) : null,
        errors: enableErrorLog ? new SizeRotatingWriter({
          dir: logDir, baseName: 'errors', maxFileBytes: errorMaxFileBytes, maxFiles: errorMaxFiles, fs: fsImpl,
        }) : null,
        critical: enableCritical ? new CriticalTailWriter({
          dir: logDir, tailEntries: criticalTailEntries, fs: fsImpl,
        }) : null,
      };
    } catch (err) {
      // 目录创建/写入器初始化失败：降级为纯内存环，但错误必须可见。
      sinks = null;
      reportWriteError(err, 'init');
    }
  }

  function persist(e, line) {
    if (!sinks) return;
    const route = sinksForLevel(e.lv, { criticalLevels });
    const targets = [];
    if (route.main && sinks.main) targets.push(['main', () => sinks.main.write(line)]);
    if (route.errors && sinks.errors) targets.push(['errors', () => sinks.errors.write(line)]);
    if (route.critical && sinks.critical) {
      targets.push(['critical', () => sinks.critical.push(line.replace(/\n$/, ''))]);
    }
    for (const [name, write] of targets) {
      try {
        write();
      } catch (err) {
        reportWriteError(err, name);
      }
    }
  }

  function log(lv, msg, meta) {
    if (LEVELS[lv] === undefined) return null;
    if (LEVELS[lv] < LEVELS[level]) return null;
    // 统一脱敏关口：消息文本与 meta 在进入任何保留结构之前脱敏。
    const safeMsg = redact(String(msg ?? ''));
    const safeMeta = meta === undefined ? null : redactValue(meta);
    const e = { lv, msg: safeMsg, meta: safeMeta, at: entries.length, time: now() };
    entries.push(e);
    // 内存环：超上限丢最旧的，避免长时间运行吃满内存（旧语义保留）。
    if (entries.length > maxEntries) entries.shift();
    if (sinks) {
      try {
        persist(e, formatEntryLine(e));
      } catch (err) {
        reportWriteError(err, 'persist');
      }
    }
    return e;
  }

  // 崩溃标记：记一条 error 级 [CRASH]（进主日志/长期错误/关键短环），
  // 并同步把最近 sceneEntries 条全级别现场写到 crash-scene.log。
  function crash(reason, meta) {
    const detail = meta && typeof meta === 'object' ? meta : { detail: meta ?? null };
    const e = log('error', `[CRASH] ${String(reason ?? 'unknown crash')}`, { kind: 'crash', ...detail });
    crashed = { reason: String(reason ?? 'unknown crash'), at: e ? e.time : now() };
    if (logDir && sinks) {
      try {
        writeSceneSnapshot(logDir, entries, { n: sceneEntries, fs: fsImpl });
      } catch (err) {
        reportWriteError(err, 'crash-scene');
      }
    }
    return e;
  }

  function status() {
    return {
      level,
      maxEntries,
      logDir: logDir ?? null,
      persisting: Boolean(sinks),
      failedWrites,
      lastError,
      writeErrors: [...writeErrors],
      crashed,
      criticalEntries: sinks?.critical ? sinks.critical.count : null,
      files: logDir ? listManagedLogFiles(logDir, { fs: fsImpl }) : [],
    };
  }

  return {
    log,
    debug(m, x) { return this.log('debug', m, x); },
    info(m, x) { return this.log('info', m, x); },
    warn(m, x) { return this.log('warn', m, x); },
    error(m, x) { return this.log('error', m, x); },
    crash,
    entries() { return [...entries]; },
    count(lv) { return entries.filter((e) => e.lv === lv).length; },
    status,
    close() {
      // 当前写入器均为同步短写/原子重写，无常驻 fd；这里保留生命周期钩子。
      sinks = null;
    },
  };
}

// 应用入口用：解析用户数据目录并创建带全部落点的桌面日志器。
// 返回 { logger, location }；location.degraded/dir===null 时调用方必须
// 在界面/诊断包中体现（导出诊断包会带上 logger-status）。
export function createDesktopLogger(options = {}) {
  const location = resolveLogDir(options);
  const logger = createLogger({ ...options, logDir: location.dir ?? undefined });
  return { logger, location };
}

// 崩溃前落盘：只写最后 N 条，且同步序列化（旧 API 保留，供既有调用/测试）。
export function snapshot(entries, n = 20) {
  return entries.slice(-n).map((e) => `${e.lv}\t${e.msg}\t${JSON.stringify(e.meta)}`).join('\n');
}
