import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeZip, readZip, crc32 } from '../src/zip.mjs';
import {
  collectSystemInfo, computePackageBudget, choosePackageMode, selectFilesForMode,
  exportDiagnosticPackage, createDiagnosticExportAction, diagnosticMenuDescriptor,
  modeFeasibilityByCaps, tailBuffer, DiagnosticBudgetError, defaultPackagePath,
  DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES, ATTACHMENT_LIMIT_PRESETS,
} from '../src/diagnostics.mjs';
import { runLoggingReplay } from '../src/replay.mjs';

function tempDir(prefix = 'pkg-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function rm(p) { fs.rmSync(p, { recursive: true, force: true }); }
function readZipEntries(zipPath) {
  return readZip(fs.readFileSync(zipPath));
}

// ============ ZIP 容器 ============

test('ZIP 写入/回读往返：中文文件名与内容、CRC 正确', () => {
  const zip = writeZip([
    { name: 'logs/日志.txt', data: '中文内容 hello' },
    { name: 'bin.dat', data: Buffer.from([0, 1, 2, 255, 128, 64]) },
  ]);
  const entries = readZip(zip);
  assert.equal(entries.length, 2);
  assert.ok(entries.every((e) => e.crcOk));
  assert.equal(entries[0].name, 'logs/日志.txt');
  assert.equal(entries[0].data.toString('utf8'), '中文内容 hello');
  assert.deepEqual([...entries[1].data], [0, 1, 2, 255, 128, 64]);
});

test('crc32 已知向量（"123456789" → 0xCBF43926）', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('同样条目两次写出字节一致（固定 DOS 时间，确定性）', () => {
  const a = writeZip([{ name: 'a.log', data: 'line1\nline2\n' }]);
  const b = writeZip([{ name: 'a.log', data: 'line1\nline2\n' }]);
  assert.ok(a.equals(b));
});

test('readZip 对非 ZIP 缓冲抛错', () => {
  assert.throws(() => readZip(Buffer.from('not a zip at all')), /ZIP/);
});

// ============ 预算公式与选档 ============

test('尺寸式子 = 日志 + 系统信息 + 配置（+容器开销估计）', () => {
  const b = computePackageBudget({ logBytes: 1000, systemInfoBytes: 200, configBytes: 50 });
  assert.equal(b.payloadBytes, 1250);
  assert.equal(b.estimatedZipBytes, 1250 + 4096);
  assert.match(b.formula, /logBytes \+ systemInfoBytes \+ configBytes/);
});

test('按 cap 公式选档：25MiB 下 essential 可行、full 不可行', () => {
  const rows = modeFeasibilityByCaps({ attachmentLimitBytes: 25 * 1024 * 1024 });
  const byMode = Object.fromEntries(rows.map((r) => [r.mode, r.fits]));
  assert.equal(byMode.full, false);   // 67.8 MiB 上界
  assert.equal(byMode.essential, true); // ≈17.8 MiB
  assert.equal(byMode.minimal, true);
});

test('按 cap 公式选档：10MiB 工单下只有 minimal 可行', () => {
  const rows = modeFeasibilityByCaps({ attachmentLimitBytes: ATTACHMENT_LIMIT_PRESETS['ticket-10m'] });
  const byMode = Object.fromEntries(rows.map((r) => [r.mode, r.fits]));
  assert.equal(byMode.full, false);
  assert.equal(byMode.essential, false); // ≈17.8 MiB > 10 MiB
  assert.equal(byMode.minimal, true);    // ≈2.8 MiB
});

test('choosePackageMode 实际字节优先：小负载在 200KiB 限下也选 full', () => {
  const files = [{ name: 'app.log', bytes: 1000, role: 'main', generation: 0 }];
  const p = choosePackageMode({
    logFiles: files, systemInfoBytes: 500, configBytes: 100,
    attachmentLimitBytes: 200 * 1024,
  });
  assert.equal(p.mode, 'full');
  assert.equal(p.fits, true);
});

test('choosePackageMode 超限时逐级降级到 minimal 并标记 fits=false', () => {
  const files = [
    { name: 'app.log', bytes: 50 * 1024 * 1024, role: 'main', generation: 0 },
    // 关键短日志本身就超过 25MiB（异常情况），连 minimal 都放不下
    { name: 'critical.log', bytes: 30 * 1024 * 1024, role: 'critical', generation: 0 },
  ];
  const p = choosePackageMode({
    logFiles: files, systemInfoBytes: 500, configBytes: 100,
    attachmentLimitBytes: 25 * 1024 * 1024,
  });
  assert.equal(p.mode, 'minimal');
  assert.equal(p.fits, false);
});

test('selectFilesForMode 各档内容正确', () => {
  const files = [
    { name: 'app.log', role: 'main', generation: 0 },
    { name: 'app.1.log', role: 'main-generation', generation: 1 },
    { name: 'errors.log', role: 'errors', generation: 0 },
    { name: 'errors.1.log', role: 'errors-generation', generation: 1 },
    { name: 'critical.log', role: 'critical', generation: 0 },
    { name: 'crash-scene.log', role: 'scene', generation: 0 },
  ];
  assert.equal(selectFilesForMode(files, 'full').length, 6);
  const ess = selectFilesForMode(files, 'essential').map((f) => f.name);
  assert.deepEqual(ess, ['app.log', 'errors.log', 'critical.log', 'crash-scene.log']);
  const min = selectFilesForMode(files, 'minimal').map((f) => f.name);
  assert.deepEqual(min, ['critical.log', 'crash-scene.log']);
});

test('tailBuffer 保留尾部最新内容并加截断标记', () => {
  const buf = Buffer.from('abcdefghijklmnopqrstuvwxyz'.repeat(10)); // 260B
  const capped = tailBuffer(buf, 80);
  const out = capped.toString('utf8');
  assert.ok(out.includes('truncated'));
  assert.ok(out.endsWith('qrstuvwxyz')); // 最末内容保留
  assert.ok(capped.length <= 80);        // 输出字节数不超过上限
  // 输入小于上限时原样返回
  assert.ok(tailBuffer(Buffer.from('short'), 100).equals(Buffer.from('short')));
  // 上限小到塞不下标记时，直接返回最后 maxBytes 字节
  assert.equal(tailBuffer(Buffer.from('abcdefghijklmnopqrstuvwxyz'), 12).toString('utf8'), 'opqrstuvwxyz');
  assert.equal(tailBuffer(buf, 0).length, 0);
});

// ============ 端到端导出 ============

test('exportDiagnosticPackage 一键产出含日志/系统信息/脱敏配置/清单的合法 ZIP', () => {
  const dir = tempDir('pkg-e2e-');
  const outDir = tempDir('pkg-out-');
  try {
    runLoggingReplay({ dir, debugCount: 200, criticalTailEntries: 30 });
    const outPath = path.join(outDir, 'diagnostic.zip');
    const fixedNow = () => new Date('2026-12-03T02:00:00Z');
    const res = exportDiagnosticPackage({
      outPath, logDir: dir,
      config: { theme: 'dark', language: 'zh-CN', password: 'cfg-secret', apiKey: 'AKIA-SECRET' },
      appName: 'mini-desktop-lab', appVersion: '1.4.2', now: fixedNow,
      attachmentLimitBytes: DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES,
      loggerStatus: { persisting: true, failedWrites: 0 },
    });
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(outPath));
    assert.ok(res.bytes <= DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES);
    assert.ok(res.entries.includes('logs/app.log'));
    assert.ok(res.entries.includes('logs/critical.log'));
    assert.ok(res.entries.includes('logs/crash-scene.log'));
    assert.ok(res.entries.includes('system-info.json'));
    assert.ok(res.entries.includes('config.redacted.json'));
    assert.ok(res.entries.includes('manifest.json'));
    assert.ok(res.entries.includes('logger-status.json'));

    const entries = readZipEntries(outPath);
    assert.ok(entries.every((e) => e.crcOk));
    const byName = Object.fromEntries(entries.map((e) => [e.name, e.data.toString('utf8')]));
    // 配置脱敏
    const cfg = JSON.parse(byName['config.redacted.json']);
    assert.equal(cfg.theme, 'dark');
    assert.equal(cfg.password, '***REDACTED***');
    assert.equal(cfg.apiKey, '***REDACTED***');
    // 系统信息不含用户名/主机名
    const sys = JSON.parse(byName['system-info.json']);
    assert.equal(sys.app.name, 'mini-desktop-lab');
    assert.equal(sys.app.version, '1.4.2');
    assert.ok(sys.runtime.platform);
    assert.ok(!('hostname' in sys.os));
    // 整个包任何成员都不含明文秘密
    const all = entries.map((e) => e.data.toString('utf8')).join('\n');
    for (const leak of ['cfg-secret', 'AKIA-SECRET', 'hunter2', 'p@ssw0rd']) {
      assert.ok(!all.includes(leak), `诊断包泄漏明文: ${leak}`);
    }
    // 清单记录了脱敏策略与预算
    const manifest = JSON.parse(byName['manifest.json']);
    assert.equal(manifest.format, 'mini-desktop-lab-diagnostic-package');
    assert.equal(manifest.redaction.writeTimeChokepoint, true);
    assert.ok(manifest.files.some((f) => f.name === 'logs/critical.log'));
  } finally { rm(dir); rm(outDir); }
});

test('诊断包在极小附件上限下裁剪日志尾部并保证不超限', () => {
  const dir = tempDir('pkg-trim-');
  const outDir = tempDir('pkg-trim-out-');
  try {
    // 手工放一份高熵 ASCII 日志（近似不可压缩），模拟异常大的关键日志
    const lines = [];
    let x = 987654321;
    for (let i = 0; i < 4000; i += 1) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      const hex = x.toString(16).padStart(8, '0');
      lines.push(`evt ${i} ${hex} ${hex.slice(0, 4)}`);
    }
    fs.writeFileSync(path.join(dir, 'critical.log'), `${lines.join('\n')}\n`); // ~200KB
    fs.writeFileSync(path.join(dir, 'crash-scene.log'), 'scene line\n');
    const outPath = path.join(outDir, 'tiny.zip');
    const res = exportDiagnosticPackage({
      outPath, logDir: dir, config: { theme: 'dark' },
      now: () => new Date('2026-12-03T02:00:00Z'),
      attachmentLimitBytes: 12 * 1024,
    });
    assert.ok(res.bytes <= 12 * 1024, `zip ${res.bytes} 应 ≤ 12KiB`);
    assert.ok(res.trimRound >= 1, '应触发裁剪轮次');
    const entries = readZipEntries(outPath);
    assert.ok(entries.every((e) => e.crcOk));
    const critical = entries.find((e) => e.name === 'logs/critical.log');
    assert.ok(critical.data.toString('utf8').includes('kept newest'));
    // 裁剪保留的是尾部最新事件
    assert.ok(critical.data.toString('utf8').includes('evt 3999'));
  } finally { rm(dir); rm(outDir); }
});

test('配置本身超过附件上限时显式抛 DiagnosticBudgetError（不产出超限包）', () => {
  const dir = tempDir('pkg-bad-');
  const outDir = tempDir('pkg-bad-out-');
  try {
    fs.writeFileSync(path.join(dir, 'critical.log'), 'x\n');
    // 高熵 ASCII 配置（DEFLATE 压不下去），120KB
    const blob = Array.from({ length: 15000 }, (_, i) => {
      const x = (Math.imul(i + 7, 2654435761) >>> 0).toString(16).padStart(8, '0');
      return x;
    }).join('');
    assert.ok(blob.length > 100 * 1024);
    const outPath = path.join(outDir, 'big-config.zip');
    assert.throws(
      () => exportDiagnosticPackage({
        outPath, logDir: dir,
        config: { blob },
        now: () => new Date('2026-12-03T02:00:00Z'),
        attachmentLimitBytes: 8 * 1024,
      }),
      DiagnosticBudgetError,
    );
    assert.ok(!fs.existsSync(outPath), '失败时不应写出 zip');
  } finally { rm(dir); rm(outDir); }
});

test('缺少 outPath/logDir 直接抛错', () => {
  assert.throws(() => exportDiagnosticPackage({ logDir: '/tmp/x' }), /outPath/);
  assert.throws(() => exportDiagnosticPackage({ outPath: '/tmp/x.zip' }), /logDir/);
});

// ============ 界面动作适配 ============

test('导出动作：chooseSavePath 给路径后一键导出并回调成功', async () => {
  const dir = tempDir('action-');
  const outDir = tempDir('action-out-');
  try {
    runLoggingReplay({ dir, debugCount: 50 });
    const outPath = path.join(outDir, 'action.zip');
    const successes = [];
    const action = createDiagnosticExportAction({
      chooseSavePath: async () => outPath,
      onSuccess: (r) => successes.push(r),
    });
    assert.equal(action.label, '导出诊断包…');
    const r = await action.run({ logDir: dir, config: { a: 1 }, now: () => new Date('2026-12-03T02:00:00Z') });
    assert.equal(r.ok, true);
    assert.equal(successes.length, 1);
    assert.ok(fs.existsSync(outPath));
    // 菜单项描述与动作打通
    const item = diagnosticMenuDescriptor(action);
    assert.equal(item.label, '导出诊断包…');
    assert.match(item.accelerator, /Shift\+D/);
  } finally { rm(dir); rm(outDir); }
});

test('导出动作：用户取消保存对话框返回 canceled 而不是错误', async () => {
  const action = createDiagnosticExportAction({ chooseSavePath: async () => null });
  const r = await action.run({ logDir: '/tmp/whatever' });
  assert.equal(r.ok, false);
  assert.equal(r.canceled, true);
});

test('导出动作：导出器抛错时转成 {ok:false,error} 并触发 onError（不吞异常）', async () => {
  const errors = [];
  const action = createDiagnosticExportAction({
    exportPackage: () => { throw new Error('disk full'); },
    onError: (e) => errors.push(e),
  });
  const r = await action.run({ outPath: '/tmp/x.zip', logDir: '/tmp/y' });
  assert.equal(r.ok, false);
  assert.match(r.error, /disk full/);
  assert.equal(errors.length, 1);
});

test('defaultPackagePath 落在用户数据目录的 diagnostics 下', () => {
  const oldHome = process.env.HOME;
  const root = tempDir('defaultpath-');
  try {
    process.env.HOME = root;
    const p = defaultPackagePath({ appName: 'app-z', now: () => new Date('2026-12-03T02:00:00Z') });
    assert.ok(p.startsWith(path.join(root, '.local', 'share', 'app-z', 'diagnostics')));
    assert.ok(p.endsWith('diagnostic-2026-12-03T02-00-00-000Z.zip'));
    assert.ok(fs.existsSync(path.dirname(p)));
  } finally {
    process.env.HOME = oldHome;
    rm(root);
  }
});
