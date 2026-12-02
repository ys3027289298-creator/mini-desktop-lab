import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  userDataDir, defaultLogDir, resolveLogDir, tempLogDir, looksLikeInstallDir, expectedLogPaths,
} from '../src/paths.mjs';
import {
  rotationPlan, shouldRotate, SizeRotatingWriter, CriticalTailWriter,
  listManagedLogFiles, retentionTier, sinksForLevel, writeSceneSnapshot,
  MAIN_MAX_FILE_BYTES, MAIN_MAX_FILES, MAIN_LOG_CAP_BYTES,
  CRITICAL_TAIL_ENTRIES, CRITICAL_LOG_CAP_BYTES,
} from '../src/rotation.mjs';
import { createLogger, createDesktopLogger } from '../src/logging.mjs';

function tempDir(prefix = 'logging-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function rm(p) { fs.rmSync(p, { recursive: true, force: true }); }
function readLines(p) {
  const t = fs.readFileSync(p, 'utf8');
  return t.split('\n').filter((l) => l.length > 0);
}

// ============ 结论 1：落盘位置 ============

test('Linux 默认日志目录在 XDG 数据目录下的用户数据目录（不是安装目录）', () => {
  const d = defaultLogDir({ platform: 'linux', homedir: '/home/tester', env: {} });
  assert.equal(d, path.join('/home/tester', '.local', 'share', 'mini-desktop-lab', 'logs'));
});

test('Linux 尊重 XDG_DATA_HOME', () => {
  const d = defaultLogDir({ platform: 'linux', homedir: '/home/tester', env: { XDG_DATA_HOME: '/data/xdg' } });
  assert.equal(d, path.join('/data/xdg', 'mini-desktop-lab', 'logs'));
});

test('Windows 日志目录在 %APPDATA%\\<app>\\logs（用户可写，不在 Program Files）', () => {
  const d = defaultLogDir({
    platform: 'win32', homedir: 'C:\\Users\\tester',
    env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' },
  });
  // 跨平台注入时也必须是纯 Windows 反斜杠路径
  assert.equal(d, 'C:\\Users\\tester\\AppData\\Roaming\\mini-desktop-lab\\logs');
  assert.ok(!/Program Files/i.test(d));
});

test('macOS 日志目录在 ~/Library/Application Support/<app>/logs', () => {
  const d = defaultLogDir({ platform: 'darwin', homedir: '/Users/tester', env: {} });
  assert.equal(d, path.join('/Users/tester', 'Library', 'Application Support', 'mini-desktop-lab', 'logs'));
});

test('三个平台的期望路径一次给齐且都在用户目录内', () => {
  const paths = expectedLogPaths();
  assert.ok(paths.win32.includes('AppData\\Roaming'));
  assert.ok(paths.darwin.startsWith('/Users/tester/Library/Application Support'));
  assert.ok(paths.linux.startsWith('/home/tester/.local/share'));
});

test('resolveLogDir 在可写主位置返回 user-data 且真实可写', () => {
  const root = tempDir('logpath-');
  try {
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    const r = resolveLogDir({ platform: 'linux', homedir: home, env: {}, tmpdir: root });
    assert.equal(r.source, 'user-data');
    assert.equal(r.degraded, false);
    assert.equal(r.error, null);
    assert.ok(fs.existsSync(path.join(r.dir, '.write-probe')) === false); // 探针文件已清理
    assert.ok(r.dir.startsWith(home));
  } finally { rm(root); }
});

test('主位置不可写（父路径是普通文件）时降级到临时目录并显式带错误', () => {
  const root = tempDir('logfallback-');
  try {
    const blocker = path.join(root, 'a-file');
    fs.writeFileSync(blocker, 'x'); // 让 primary 的某个父级变成文件 → mkdir recursive 失败
    const r = resolveLogDir({
      platform: 'linux', homedir: blocker, env: {}, tmpdir: root,
      appName: 'app-x',
    });
    // homedir=blocker（一个文件），primary = blocker/.local/share/app-x/logs 无法创建
    assert.equal(r.source, 'temp');
    assert.equal(r.degraded, true);
    assert.ok(r.error && r.error.length > 0); // 失败原因被保留，不再静默
    assert.ok(r.dir.startsWith(root));
    assert.ok(fs.existsSync(r.dir));
  } finally { rm(root); }
});

test('looksLikeInstallDir 识别系统盘受保护安装位置', () => {
  assert.ok(looksLikeInstallDir('C:\\Program Files\\MiniApp\\logs', { platform: 'win32' }));
  assert.ok(looksLikeInstallDir('/usr/share/miniapp/logs', { platform: 'linux' }));
  assert.ok(looksLikeInstallDir('/Applications/MiniApp.app/Contents/logs', { platform: 'darwin' }));
  assert.ok(!looksLikeInstallDir('/home/ys/.local/share/miniapp/logs', { platform: 'linux' }));
});

test('createDesktopLogger 端到端：真实落盘到解析出的用户数据目录且 status 可见', () => {
  const root = tempDir('desktop-logger-');
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const { logger, location } = createDesktopLogger({
    platform: 'linux', homedir: home, env: {}, tmpdir: root,
    reportStderr: false,
  });
  logger.info('hello desktop');
  logger.error('boom');
  const st = logger.status();
  assert.equal(location.source, 'user-data');
  assert.equal(st.persisting, true);
  assert.equal(st.failedWrites, 0);
  assert.ok(fs.existsSync(path.join(location.dir, 'app.log')));
  assert.ok(fs.existsSync(path.join(location.dir, 'critical.log')));
  logger.close();
  rm(root);
});

// ============ 结论 2：轮转与保留策略 ============

test('轮转计划闭式式：cap = 单文件 × 世代数', () => {
  const p = rotationPlan({ maxFileBytes: MAIN_MAX_FILE_BYTES, maxFiles: MAIN_MAX_FILES });
  assert.equal(p.maxFileBytes, 10 * 1024 * 1024);
  assert.equal(p.maxFiles, 5);
  assert.equal(p.capBytes, MAIN_LOG_CAP_BYTES);
  assert.equal(MAIN_LOG_CAP_BYTES, 50 * 1024 * 1024);
});

test('轮转参数非法抛错（不静默）', () => {
  assert.throws(() => rotationPlan({ maxFileBytes: 0, maxFiles: 5 }), /正整数/);
  assert.throws(() => rotationPlan({ maxFileBytes: 1024, maxFiles: 0 }), /≥1/);
  assert.throws(() => rotationPlan({ maxFileBytes: 1.5, maxFiles: 3 }), /正整数/);
});

test('shouldRotate 边界：current+incoming 严格大于阈值才转', () => {
  assert.equal(shouldRotate(90, 10, 100), false); // 恰好 100
  assert.equal(shouldRotate(91, 10, 100), true);
});

test('级别保留档位：warn/error 长期，debug 只在最近段', () => {
  assert.equal(retentionTier('error'), 'long-term');
  assert.equal(retentionTier('warn'), 'long-term');
  assert.equal(retentionTier('info'), 'main-window');
  assert.equal(retentionTier('debug'), 'recent-only');
  assert.deepEqual(sinksForLevel('debug'), { main: true, errors: false, critical: false });
  assert.deepEqual(sinksForLevel('warn'), { main: true, errors: true, critical: true });
  assert.deepEqual(sinksForLevel('error'), { main: true, errors: true, critical: true });
});

test('SizeRotatingWriter 按大小轮转且世代数不超过 maxFiles、总量有上界', () => {
  const dir = tempDir('rotate-');
  try {
    const w = new SizeRotatingWriter({ dir, baseName: 'app', maxFileBytes: 256, maxFiles: 3 });
    for (let i = 0; i < 80; i += 1) w.write(`line-${i}-${'a'.repeat(20)}\n`); // 每行 ~32B
    const files = fs.readdirSync(dir).filter((n) => n.startsWith('app'));
    // 受管文件：app.log + app.1.log + app.2.log（maxFiles=3 → 最多 3 个）
    assert.ok(files.length <= 3, `文件数 ${files.length} 应 ≤3: ${files}`);
    const total = files.reduce((s, n) => s + fs.statSync(path.join(dir, n)).size, 0);
    assert.ok(total <= 256 * 3 + 200, `总量 ${total} 应接近上界 768`);
    // 最老世代 app.3 不应存在
    assert.ok(!fs.existsSync(path.join(dir, 'app.3.log')));
    // 最新内容在活动文件里
    const active = readLines(path.join(dir, 'app.log')).join('\n');
    assert.ok(active.includes('line-79'));
    w.close?.();
  } finally { rm(dir); }
});

test('CriticalTailWriter 只保留最近 K 条，文件中恰好 K 行且是最新的', () => {
  const dir = tempDir('critical-');
  try {
    const w = new CriticalTailWriter({ dir, tailEntries: 50 });
    for (let i = 0; i < 200; i += 1) w.push(`key-event-${i}`);
    assert.equal(w.count, 50);
    const lines = readLines(path.join(dir, 'critical.log'));
    assert.equal(lines.length, 50);
    assert.equal(lines[0], 'key-event-150');
    assert.equal(lines[49], 'key-event-199');
    // 关键短日志不产生轮转世代文件，tmp 已原子改名
    assert.deepEqual(fs.readdirSync(dir).sort(), ['critical.log']);
  } finally { rm(dir); }
});

test('关键短日志扛得住 debug 洪泛：洪泛不进 critical，崩溃标记留在尾部', () => {
  const dir = tempDir('survive-');
  try {
    const logger = createLogger({
      level: 'debug', logDir: dir, reportStderr: false,
      criticalTailEntries: 20, maxEntries: 10000,
    });
    for (let i = 0; i < 5000; i += 1) logger.debug(`flood-${i} ${'x'.repeat(100)}`);
    logger.warn('scene-warn-1');
    logger.error('scene-error-1');
    logger.crash('crash-marker-X');
    const lines = readLines(path.join(dir, 'critical.log'));
    assert.ok(lines.some((l) => l.includes('scene-warn-1')));
    assert.ok(lines[lines.length - 1].includes('[CRASH] crash-marker-X'));
    // debug 洪泛一条都不进关键短日志
    assert.ok(!lines.some((l) => l.includes('flood-')));
    logger.close();
  } finally { rm(dir); }
});

test('写失败被计数并回调，不被静默吞掉（目录被删后继续写）', () => {
  const dir = tempDir('writefail-');
  try {
    const errors = [];
    const logger = createLogger({
      logDir: dir, reportStderr: false,
      onWriteError: (err, sink) => errors.push({ sink, message: err.message }),
    });
    logger.info('before');
    // 删掉目录，迫使后续 append 失败
    rm(dir);
    logger.info('after-dir-removed');
    const st = logger.status();
    assert.ok(st.failedWrites >= 1);
    assert.ok(st.lastError && st.lastError.sink);
    assert.ok(errors.length >= 1 && errors[0].sink === 'main');
    // 内存环仍然可用（日志主路径不被写失败拖垮）
    assert.ok(logger.entries().some((e) => e.msg === 'after-dir-removed'));
    logger.close();
  } finally { rm(dir); }
});

test('writeSceneSnapshot 同步写最近 N 条全级别现场', () => {
  const dir = tempDir('scene-');
  try {
    const entries = Array.from({ length: 30 }, (_, i) => ({ lv: 'info', msg: `m${i}`, meta: null }));
    const r = writeSceneSnapshot(dir, entries, { n: 5 });
    assert.equal(r.lines, 5);
    const lines = readLines(path.join(dir, 'crash-scene.log'));
    assert.equal(lines[0].includes('m25'), true);
    assert.ok(lines[4].includes('m29'));
  } finally { rm(dir); }
});

test('listManagedLogFiles 按收集顺序列出受管文件并带字节数', () => {
  const dir = tempDir('listfiles-');
  try {
    const logger = createLogger({ logDir: dir, reportStderr: false });
    logger.info('x'); logger.warn('y');
    logger.close();
    const files = listManagedLogFiles(dir).map((f) => f.name);
    assert.ok(files.includes('app.log'));
    assert.ok(files.includes('errors.log'));
    assert.ok(files.includes('critical.log'));
    assert.ok(files[0] === 'app.log');
  } finally { rm(dir); }
});
