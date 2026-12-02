// 诊断包导出（三个结论之三）：界面「导出诊断包」按钮的后端，一键把
//   日志（按预算选档）+ 系统信息 + 脱敏后配置 + 清单
// 打成一个 ZIP。
//
// 尺寸式子（题述）：
//   packageBytes ≈ Σ 日志字节 + systemInfoBytes + configBytes + zip容器开销
// 上界不由人随手定十兆，而由「工单/邮件附件限制」定出：
//   目标：packageBytes ≤ attachmentLimitBytes（默认取常见紧约束 25 MiB，
//   可按实际工单系统传入 10/20/25 MiB）。
// 按上界选档，超过就只带关键部分：
//   full      全部受管日志（策略上界 67.8 MiB，25 MiB 下按 cap 公式必然超）
//   essential critical.log + crash-scene.log + app/errors 活动文件（上界 ≈17.8 MiB）
//   minimal   仅 critical.log + crash-scene.log（上界 2.8 MiB，10 MiB 工单也能过）
// 导出后回读 ZIP 自检并核对实际字节；仍超限时对日志尾部做截断重试，
// 配置/系统信息本身超界则显式抛错（不静默产出发不出去的包）。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeZip, readZip } from './zip.mjs';
import { redact, redactConfig } from './redact.mjs';
import {
  MiB,
  listManagedLogFiles,
  FULL_LOG_CAP_BYTES,
  ESSENTIAL_LOG_CAP_BYTES,
  MINIMAL_LOG_CAP_BYTES,
} from './rotation.mjs';
import { APP_NAME_DEFAULT, userDataDir } from './paths.mjs';

const KiB = 1024;

// 常见附件上界预设（单位字节）。实际值以目标工单/邮件系统文档为准，
// 调用方应把真实限制作为 attachmentLimitBytes 传入，而不是写死十兆。
export const ATTACHMENT_LIMIT_PRESETS = {
  'ticket-10m': 10 * MiB, // 不少工单系统/自建附件默认 10 MiB
  'email-outlook-20m': 20 * MiB,
  'email-gmail-25m': 25 * MiB, // Gmail/常见邮件网关 25 MiB
  'ticket-25m': 25 * MiB,
};
export const DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES = ATTACHMENT_LIMIT_PRESETS['ticket-25m'];

// ZIP 容器开销保守估计（本地头+中央头+文件名+EOCD），4 KiB 足以覆盖本包条目数。
export const ZIP_CONTAINER_OVERHEAD_BYTES = 4 * KiB;

export const PACKAGE_MODES = ['full', 'essential', 'minimal'];

export class DiagnosticBudgetError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'DiagnosticBudgetError';
    this.details = details;
  }
}

// 系统信息：只采集诊断崩溃所需的环境事实，默认不含用户名/家目录/主机名。
export function collectSystemInfo({
  appName = APP_NAME_DEFAULT,
  appVersion = '0.0.0',
  now = () => new Date().toISOString(),
  platform = process.platform,
  arch = process.arch,
  nodeVersion = process.version,
  osType = os.type(),
  osRelease = os.release(),
  cpus = os.cpus(),
  totalMemoryBytes = os.totalmem(),
  freeMemoryBytes = os.freemem(),
  includeHostname = false,
  hostname = os.hostname(),
} = {}) {
  return {
    app: { name: appName, version: appVersion },
    runtime: { node: nodeVersion, platform, arch },
    os: {
      type: osType,
      release: osRelease,
      ...(includeHostname ? { hostname } : {}),
    },
    hardware: {
      cpuCount: Array.isArray(cpus) ? cpus.length : 0,
      cpuModel: Array.isArray(cpus) && cpus[0] ? cpus[0].model : null,
      totalMemoryBytes,
      freeMemoryBytes,
    },
    collectedAt: typeof now === 'function' ? now() : now,
  };
}

// 尺寸式子（题述公式的直接实现）。
export function computePackageBudget({
  logBytes = 0,
  systemInfoBytes = 0,
  configBytes = 0,
  containerOverheadBytes = ZIP_CONTAINER_OVERHEAD_BYTES,
} = {}) {
  const payloadBytes = logBytes + systemInfoBytes + configBytes;
  return {
    formula: 'logBytes + systemInfoBytes + configBytes',
    logBytes,
    systemInfoBytes,
    configBytes,
    payloadBytes,
    containerOverheadBytes,
    estimatedZipBytes: payloadBytes + containerOverheadBytes,
  };
}

// 按档位选择日志文件。
export function selectFilesForMode(logFiles, mode) {
  switch (mode) {
    case 'full':
      return [...logFiles];
    case 'essential':
      return logFiles.filter((f) => f.role === 'critical' || f.role === 'scene'
        || (f.role === 'main' && f.generation === 0)
        || (f.role === 'errors' && f.generation === 0));
    case 'minimal':
      return logFiles.filter((f) => f.role === 'critical' || f.role === 'scene');
    default:
      throw new Error(`未知诊断包档位: ${mode}`);
  }
}

// 纯预算选档：给了 logFiles 就按实际字节，否则按各档策略上界（cap 公式校准用）。
export function choosePackageMode({
  logFiles = null,
  modeLogBytes = null,
  systemInfoBytes = 0,
  configBytes = 0,
  attachmentLimitBytes = DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES,
  containerOverheadBytes = ZIP_CONTAINER_OVERHEAD_BYTES,
} = {}) {
  const bytesByMode = modeLogBytes ?? {
    full: logFiles ? selectFilesForMode(logFiles, 'full').reduce((s, f) => s + f.bytes, 0) : FULL_LOG_CAP_BYTES,
    essential: logFiles ? selectFilesForMode(logFiles, 'essential').reduce((s, f) => s + f.bytes, 0) : ESSENTIAL_LOG_CAP_BYTES,
    minimal: logFiles ? selectFilesForMode(logFiles, 'minimal').reduce((s, f) => s + f.bytes, 0) : MINIMAL_LOG_CAP_BYTES,
  };
  for (const mode of PACKAGE_MODES) {
    const budget = computePackageBudget({
      logBytes: bytesByMode[mode] ?? 0,
      systemInfoBytes, configBytes, containerOverheadBytes,
    });
    if (budget.estimatedZipBytes <= attachmentLimitBytes) {
      return { mode, selectedMode: mode, fits: true, downgraded: mode !== 'full', limitBytes: attachmentLimitBytes, ...budget };
    }
  }
  const budget = computePackageBudget({
    logBytes: bytesByMode.minimal ?? 0,
    systemInfoBytes, configBytes, containerOverheadBytes,
  });
  return { mode: 'minimal', selectedMode: 'minimal', fits: false, downgraded: true, limitBytes: attachmentLimitBytes, ...budget };
}

// 保留文件尾部 maxBytes（最新内容），前面加截断标记。
export function tailBuffer(buffer, maxBytes) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer));
  if (maxBytes <= 0) return Buffer.from('');
  if (buf.length <= maxBytes) return buf;
  const marker = Buffer.from(`…[truncated ${buf.length - maxBytes} bytes, kept newest]\n`, 'utf8');
  if (marker.length >= maxBytes) return buf.subarray(buf.length - maxBytes); // 上限太小：不塞标记
  const keep = maxBytes - marker.length;
  return Buffer.concat([marker, buf.subarray(buf.length - keep)]);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// 构建 ZIP 条目。tailCaps: { [zipName]: maxBytes } 用于超预算时的尾部裁剪。
function buildZipEntries({
  logDir,
  mode,
  systemInfoJson,
  configJson,
  loggerStatus,
  fsImpl,
  tailCaps = {},
  reRedactLogs = true,
}) {
  const entries = [];
  const selected = selectFilesForMode(listManagedLogFiles(logDir, { fs: fsImpl }), mode);
  const fileManifest = [];
  for (const f of selected) {
    let data = fsImpl.readFileSync(f.path);
    if (reRedactLogs) data = Buffer.from(redact(data.toString('utf8')), 'utf8'); // 导出前再脱敏一次
    const zipName = `logs/${f.name}`;
    if (tailCaps[zipName] !== undefined) data = tailBuffer(data, tailCaps[zipName]);
    entries.push({ name: zipName, data });
    fileManifest.push({ name: zipName, role: f.role, bytes: data.length, sha256: sha256(data) });
  }
  entries.push({ name: 'system-info.json', data: systemInfoJson });
  entries.push({ name: 'config.redacted.json', data: configJson });
  if (loggerStatus) entries.push({ name: 'logger-status.json', data: JSON.stringify(loggerStatus, null, 2) });
  return { entries, fileManifest };
}

function buildManifest({ appName, appVersion, createdAt, limit, mode, trimRound, planBudget, fileManifest, systemInfoBytes, configBytes, loggerStatusPresent }) {
  return {
    format: 'mini-desktop-lab-diagnostic-package',
    packageVersion: 1,
    app: { name: appName, version: appVersion },
    createdAt,
    attachmentLimitBytes: limit,
    selectedMode: mode,
    budget: {
      formula: 'logBytes + systemInfoBytes + configBytes + zipContainerOverhead',
      logBytes: planBudget.logBytes,
      systemInfoBytes,
      configBytes,
      estimatedZipBytes: planBudget.estimatedZipBytes,
      actualZipBytes: null,
    },
    redaction: {
      writeTimeChokepoint: true, // 日志在 logger.log 入口统一脱敏后才进入任何保留结构
      exportReRedaction: true,   // 导出时对日志内容再脱敏一次（防历史/外部日志残留）
      configRedacted: true,
    },
    files: [
      ...fileManifest,
      { name: 'system-info.json', bytes: systemInfoBytes },
      { name: 'config.redacted.json', bytes: configBytes },
      ...(loggerStatusPresent ? [{ name: 'logger-status.json' }] : []),
      { name: 'manifest.json' },
    ],
    ...(trimRound ? { trimRound } : {}),
  };
}

// 一键导出。成功返回 { ok, path, bytes, mode, entries, manifest }；
// 预算无法满足时抛 DiagnosticBudgetError（UI 动作层捕获并提示，不静默）。
export function exportDiagnosticPackage(options = {}) {
  const {
    outPath,
    logDir,
    config = {},
    systemInfo: systemInfoOverride,
    loggerStatus = null,
    appName = APP_NAME_DEFAULT,
    appVersion = '0.0.0',
    attachmentLimitBytes = DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES,
    now = () => new Date(),
    fs: fsImpl = fs,
    reRedactLogs = true,
  } = options;
  if (!outPath) throw new Error('exportDiagnosticPackage 需要 outPath（界面层应由保存对话框给出）');
  if (!logDir) throw new Error('exportDiagnosticPackage 需要 logDir');

  const createdAt = (typeof now === 'function' ? now() : now).toISOString();
  const systemInfo = systemInfoOverride ?? collectSystemInfo({ appName, appVersion, now: createdAt });
  const configSafe = redactConfig(config ?? {});
  const systemInfoJson = `${JSON.stringify(systemInfo, null, 2)}\n`;
  const configJson = `${JSON.stringify(configSafe, null, 2)}\n`;
  const systemInfoBytes = Buffer.byteLength(systemInfoJson);
  const configBytes = Buffer.byteLength(configJson);

  const logFiles = listManagedLogFiles(logDir, { fs: fsImpl });
  const plan = choosePackageMode({ logFiles, systemInfoBytes, configBytes, attachmentLimitBytes });

  let mode = plan.mode;
  let trimRound = 0;
  let { entries, fileManifest } = buildZipEntries({
    logDir, mode, systemInfoJson, configJson, loggerStatus, fsImpl, reRedactLogs,
  });

  let manifest = buildManifest({
    appName, appVersion, createdAt, limit: attachmentLimitBytes, mode, trimRound,
    planBudget: plan, fileManifest, systemInfoBytes, configBytes,
    loggerStatusPresent: Boolean(loggerStatus),
  });
  let manifestEntry = { name: 'manifest.json', data: `${JSON.stringify(manifest, null, 2)}\n` };
  let zip = writeZip([...entries, manifestEntry]);

  // 硬尺寸约束：超附件上界就降到 minimal 并对每个日志文件尾部裁剪；
  // 首轮按剩余预算给上限，之后每轮减半，保证收敛到只剩系统信息+配置+清单。
  let perFileCap = null;
  while (zip.length > attachmentLimitBytes && trimRound < 5) {
    trimRound += 1;
    mode = 'minimal-trimmed';
    const logEntryCount = entries.filter((e) => e.name.startsWith('logs/')).length || 1;
    if (perFileCap === null) {
      const fixedOverhead = systemInfoBytes + configBytes
        + Buffer.byteLength(manifestEntry.data) + ZIP_CONTAINER_OVERHEAD_BYTES;
      const logBudget = Math.max(0, Math.floor((attachmentLimitBytes - fixedOverhead) * 0.9));
      perFileCap = Math.floor(logBudget / logEntryCount);
    } else {
      perFileCap = Math.max(0, Math.floor(perFileCap / 2));
    }
    const tailCaps = {};
    for (const e of entries) {
      if (e.name.startsWith('logs/')) tailCaps[e.name] = perFileCap;
    }
    const rebuilt = buildZipEntries({
      logDir, mode: 'minimal', systemInfoJson, configJson, loggerStatus, fsImpl,
      tailCaps, reRedactLogs,
    });
    entries = rebuilt.entries;
    fileManifest = rebuilt.fileManifest;
    manifest = buildManifest({
      appName, appVersion, createdAt, limit: attachmentLimitBytes, mode, trimRound,
      planBudget: plan, fileManifest, systemInfoBytes, configBytes,
      loggerStatusPresent: Boolean(loggerStatus),
    });
    manifestEntry = { name: 'manifest.json', data: `${JSON.stringify(manifest, null, 2)}\n` };
    zip = writeZip([...entries, manifestEntry]);
  }

  if (zip.length > attachmentLimitBytes) {
    throw new DiagnosticBudgetError(
      `诊断包 ${(zip.length / MiB).toFixed(2)} MiB 超过工单附件上限 ${(attachmentLimitBytes / MiB).toFixed(1)} MiB；`
      + '系统信息或配置本身过大，请精简配置后重试',
      { zipBytes: zip.length, limitBytes: attachmentLimitBytes },
    );
  }

  // 回读自检：结构合法且 CRC 全部正确。
  const verified = readZip(zip);
  if (verified.some((e) => !e.crcOk)) {
    throw new Error('诊断包 ZIP 自检失败：CRC 校验不通过');
  }

  fsImpl.mkdirSync(path.dirname(outPath), { recursive: true });
  fsImpl.writeFileSync(outPath, zip);

  const finalManifest = JSON.parse(manifestEntry.data);
  finalManifest.budget.actualZipBytes = zip.length;

  return {
    ok: true,
    path: outPath,
    bytes: zip.length,
    limitBytes: attachmentLimitBytes,
    mode,
    trimRound,
    entries: verified.map((e) => e.name),
    manifest: finalManifest,
  };
}

// 界面动作适配：把「导出诊断包」按钮接到导出器。
// chooseSavePath 由 UI 层注入（Electron dialog.showSaveDialog 之类）；
// 不注入时要求 options.outPath。任何失败都转成 { ok:false } 并回调 onError，
// 由界面提示用户 —— 杜绝「点了没反应/失败被吞」。
export function createDiagnosticExportAction(deps = {}) {
  const {
    exportPackage = exportDiagnosticPackage,
    chooseSavePath = null,
    onSuccess = null,
    onError = null,
    defaultFileName = `diagnostic-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`,
  } = deps;
  return {
    id: 'export-diagnostic-package',
    label: '导出诊断包…',
    async run(options = {}) {
      try {
        let outPath = options.outPath;
        if (!outPath && typeof chooseSavePath === 'function') {
          outPath = await chooseSavePath({ defaultFileName: options.defaultFileName || defaultFileName });
        }
        if (!outPath) return { ok: false, canceled: true };
        const result = await exportPackage({ ...options, outPath });
        if (typeof onSuccess === 'function') onSuccess(result);
        return result;
      } catch (err) {
        if (typeof onError === 'function') onError(err);
        return { ok: false, error: String(err?.message || err), name: err?.name };
      }
    },
  };
}

// 菜单项描述（与本实验室 menu 模块的描述式约定同构），click 触发同一动作。
export function diagnosticMenuDescriptor(action) {
  return {
    id: 'help.export-diagnostics',
    label: '导出诊断包…',
    accelerator: 'CmdOrCtrl+Shift+D',
    click: () => action.run(),
  };
}

// 默认导出路径：<userData>/diagnostics/diagnostic-<timestamp>.zip
export function defaultPackagePath({ appName = APP_NAME_DEFAULT, now = () => new Date(), fs: fsImpl = fs } = {}) {
  const dir = path.join(userDataDir({ appName }), 'diagnostics');
  fsImpl.mkdirSync(dir, { recursive: true });
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  return path.join(dir, `diagnostic-${stamp}.zip`);
}

// 供 bench/报告使用：把 cap 公式与附件限制直接对照，返回三档是否可行。
export function modeFeasibilityByCaps({
  attachmentLimitBytes = DEFAULT_TICKET_ATTACHMENT_LIMIT_BYTES,
  systemInfoBytes = 4 * KiB,
  configBytes = 64 * KiB,
} = {}) {
  const overhead = ZIP_CONTAINER_OVERHEAD_BYTES;
  return [
    { mode: 'full', logCapBytes: FULL_LOG_CAP_BYTES },
    { mode: 'essential', logCapBytes: ESSENTIAL_LOG_CAP_BYTES },
    { mode: 'minimal', logCapBytes: MINIMAL_LOG_CAP_BYTES },
  ].map((r) => {
    const estimatedBytes = r.logCapBytes + systemInfoBytes + configBytes + overhead;
    return { ...r, estimatedBytes, limitBytes: attachmentLimitBytes, fits: estimatedBytes <= attachmentLimitBytes };
  });
}
