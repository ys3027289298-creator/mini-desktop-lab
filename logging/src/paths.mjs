// 日志落盘位置（三个结论之一）。
//
// 故障根因：日志默认写安装目录（Windows 下 C:\Program Files\<app> 这类系统盘
// 受保护位置），普通用户没有写权限；而写失败被静默吞掉，于是用户按指引去目录里
// 找日志时目录是空的。
//
// 结论：日志一律写到「每用户数据目录」下的 logs/ —— 该位置由操作系统保证当前
// 用户可写，且与 Electron app.getPath('userData') 的约定同构：
//   Windows : %APPDATA%\<appName>\logs          （C:\Users\<u>\AppData\Roaming\...）
//   macOS   : ~/Library/Application Support\<appName>\logs
//   Linux   : $XDG_DATA_HOME\<appName>\logs，缺省 ~/.local/share/<appName>\logs
// 主位置不可用时（权限/磁盘/环境异常）降级到 os.tmpdir() 下的独立目录，
// 并把降级原因作为结果显式返回 —— 调用方必须让它可见（status / 诊断包），
// 绝不允许再出现「写失败被静默吞掉」。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_NAME_DEFAULT = 'mini-desktop-lab';

// 纯路径策略：输入平台/环境/家目录，输出该平台的每用户数据目录（不含 logs）。
// 注意：跨平台注入（在 Linux 上校验 Windows 路径）时用对应平台的 path 实现，
// 保证分隔符符合目标平台约定；真实运行时 platform === process.platform，
// 与 node:fs 使用的宿主 path 一致。
export function userDataDir({
  appName = APP_NAME_DEFAULT,
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) {
  const p = platform === 'win32' ? path.win32 : path;
  if (platform === 'win32') {
    const appData = env.APPDATA || p.join(homedir, 'AppData', 'Roaming');
    return p.join(appData, appName);
  }
  if (platform === 'darwin') {
    // Apple 另有 ~/Library/Logs/<app> 的日志惯例；本实现统一放在用户数据目录下，
    // 与 Windows/Linux 的 <userData>/logs 保持同一套结构，便于诊断包收集。
    return p.join(homedir, 'Library', 'Application Support', appName);
  }
  const dataHome = env.XDG_DATA_HOME || p.join(homedir, '.local', 'share');
  return p.join(dataHome, appName);
}

// 日志目录 = 用户数据目录 / logs。
export function defaultLogDir(options = {}) {
  const p = options.platform === 'win32' ? path.win32 : path;
  return p.join(userDataDir(options), 'logs');
}

// 最后兜底：系统临时目录下的应用专属目录（任何账号都可写）。
export function tempLogDir({ appName = APP_NAME_DEFAULT, tmpdir = os.tmpdir() } = {}) {
  return path.join(tmpdir, `${appName}-logs`);
}

function tryWritableDir(dir, fsImpl, { probe = true } = {}) {
  fsImpl.mkdirSync(dir, { recursive: true });
  if (probe) {
    const probeFile = path.join(dir, '.write-probe');
    fsImpl.writeFileSync(probeFile, 'ok');
    fsImpl.rmSync(probeFile, { force: true });
  }
  return true;
}

// 解析一个「保证可写或显式报错」的日志目录。
// 返回 { dir, source, degraded, error, attempts }：
//   source: 'user-data' | 'temp' | 'none'
//   degraded=true 表示没有用成首选用户数据目录；error 携带首个失败原因。
export function resolveLogDir(options = {}) {
  const {
    appName = APP_NAME_DEFAULT,
    platform = process.platform,
    env = process.env,
    homedir = os.homedir(),
    tmpdir = os.tmpdir(),
    fs: fsImpl = fs,
    probe = true,
  } = options;

  const primary = defaultLogDir({ appName, platform, env, homedir });
  const attempts = [];

  try {
    tryWritableDir(primary, fsImpl, { probe });
    return { dir: primary, source: 'user-data', degraded: false, error: null, attempts };
  } catch (err) {
    attempts.push({ dir: primary, stage: 'primary', error: String(err?.message || err) });
  }

  const fallback = tempLogDir({ appName, tmpdir });
  try {
    tryWritableDir(fallback, fsImpl, { probe });
    return {
      dir: fallback, source: 'temp', degraded: true,
      error: attempts[0]?.error ?? 'primary log dir unavailable', attempts,
    };
  } catch (err) {
    attempts.push({ dir: fallback, stage: 'temp', error: String(err?.message || err) });
    return { dir: null, source: 'none', degraded: true, error: String(err?.message || err), attempts };
  }
}

// 判断一个目录是不是「安装目录」类的受保护位置（用于识别旧默认值/迁移诊断）。
export function looksLikeInstallDir(dir, { platform = process.platform, homedir = os.homedir() } = {}) {
  const p = String(dir ?? '');
  if (platform === 'win32') {
    return /^[A-Za-z]:\\Program Files(?: \(x86\))?\\/i.test(p) || /^[A-Za-z]:\\Windows\\/i.test(p);
  }
  if (platform === 'darwin') {
    return p.startsWith('/Applications/') || p.startsWith('/System/') || p.startsWith('/Library/');
  }
  return p.startsWith('/usr/') || p.startsWith('/opt/') || p.startsWith('/etc/') || p.startsWith('/var/');
}

// 给定注入的平台环境，产出三个平台的期望路径（测试与报告校准用）。
export function expectedLogPaths(options = {}) {
  return {
    win32: defaultLogDir({ ...options, platform: 'win32', homedir: options.winHomedir || 'C:\\Users\\tester', env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming', ...options.env } }),
    darwin: defaultLogDir({ ...options, platform: 'darwin', homedir: options.macHomedir || '/Users/tester', env: { ...options.env } }),
    linux: defaultLogDir({ ...options, platform: 'linux', homedir: options.linuxHomedir || '/home/tester', env: { XDG_DATA_HOME: '', ...options.env } }),
  };
}
