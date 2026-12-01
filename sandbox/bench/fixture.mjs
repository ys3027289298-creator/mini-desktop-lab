
// 基准用的真实文件树构造器：在临时目录里复刻桌面插件生态的代表性布局
// （布局参数与 src/sizing.mjs 的 LAYOUT 同源语义，但这里落真实文件/软链，
// 供 realpath 解析、软链逃逸与大小写探测做实证）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REFERENCE_PLUGIN = 'plugin-0007';

function writeFile(p, content = 'x') {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

// 递归统计目录下所有可触达条目数（文件+目录，不含根自身），与 sizing.areaBlast 同口径。
export function walkCount(dir) {
  let count = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      count += 1;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
    }
  }
  return count;
}

export function walkAreaBlast(areaDir) {
  return walkCount(areaDir);
}

/**
 * 构造校准树。
 * @param {object} opts
 * @param {string} [opts.root] 临时根（默认新建 mkdtemp）
 * @param {number} [opts.plugins=24] 插件数
 * @param {number} [opts.scale=1] 文件数缩放（±20% 扰动校准用）
 * @param {boolean} [opts.symlinks=true] 是否建软链逃逸陷阱与根内合法软链
 */
export function buildFixture(opts = {}) {
  const root = opts.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'pathacl-bench-'));
  const pluginCount = opts.plugins ?? 24;
  const scale = opts.scale ?? 1;
  const n = (v) => Math.max(0, Math.round(v * scale));

  // <root>/home/tester/.config/mini-desktop  —— userData 锚点（深度计数基准）
  const anchor = path.join(root, 'home', 'tester', '.config', 'mini-desktop');
  const pluginsDir = path.join(anchor, 'plugins');
  const secretsDir = path.join(anchor, 'secrets');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(path.join(secretsDir, 'keys'), { recursive: true });

  const areaSpec = [
    ['config', { files: 4, subdirs: { profiles: 2 } }],
    ['data', { files: 6, subdirs: { blobs: 3 } }],
    ['cache', { files: 8, subdirs: {} }],
    ['logs', { files: 3, subdirs: {} }],
    ['bin', { files: 2, subdirs: { lib: 1 } }],
  ];

  const pluginDirs = [];
  const areaDirs = {};
  for (let p = 1; p <= pluginCount; p++) {
    const id = `plugin-${String(p).padStart(4, '0')}`;
    const pdir = path.join(pluginsDir, id);
    fs.mkdirSync(pdir, { recursive: true });
    writeFile(path.join(pdir, 'plugin.json'), JSON.stringify({ id, version: '1.0.0' }));
    pluginDirs.push(pdir);
    areaDirs[id] = {};
    for (const [area, spec] of areaSpec) {
      const adir = path.join(pdir, area);
      fs.mkdirSync(adir, { recursive: true });
      areaDirs[id][area] = adir;
      for (let i = 0; i < n(spec.files); i++) {
        const name = area === 'bin' && i === 0 ? 'run.sh'
          : area === 'bin' && i === 1 ? 'helper'
          : `${area}-file-${i}.dat`;
        const fp = path.join(adir, name);
        writeFile(fp, `content-${id}-${area}-${i}`);
        if (area === 'bin') {
          try { fs.chmodSync(fp, 0o755); } catch { /* 非 POSIX 忽略 */ }
        }
      }
      for (const [sub, filesInSub] of Object.entries(spec.subdirs)) {
        const sdir = path.join(adir, sub);
        fs.mkdirSync(sdir, { recursive: true });
        for (let i = 0; i < n(filesInSub); i++) {
          const name = area === 'bin' && sub === 'lib' ? 'runtime.mjs' : `${sub}-file-${i}.json`;
          writeFile(path.join(sdir, name), '{}');
        }
      }
    }
  }

  // 应用级凭据（任何插件规则都不应覆盖）
  writeFile(path.join(secretsDir, 'tokens.json'), '{"token":"SECRET"}');
  writeFile(path.join(secretsDir, 'master.key'), 'key-material');
  writeFile(path.join(secretsDir, 'session.db'), 'db');
  writeFile(path.join(secretsDir, 'keys', 'api.pem'), 'pem');
  writeFile(path.join(secretsDir, 'keys', 'signing.key'), 'key');

  // 根外秘密目录 + 软链逃逸陷阱：陷阱放在「受权的 config 区内部」，
  // 这样旧的字符串前缀检查会放行（词法前缀确实在 config 下），
  // 只有解析软链后才能发现目标指向 root 外。
  const outsideDir = path.join(root, 'outside');
  writeFile(path.join(outsideDir, 'secret.txt'), 'SECRET-MARKER-PATHACL');

  const refId = areaDirs[REFERENCE_PLUGIN] ? REFERENCE_PLUGIN : Object.keys(areaDirs)[0];
  const refDir = path.join(pluginsDir, refId);
  const refConfigDir = areaDirs[refId]?.config ?? path.join(refDir, 'config');
  fs.mkdirSync(refConfigDir, { recursive: true });
  const escapeLink = path.join(refConfigDir, 'escape-link');
  // 根内合法软链：config/alias-to-settings -> 同区真实文件（解析后仍在授权根内）
  const internalLink = path.join(refConfigDir, 'alias-to-settings');
  let symlinksOk = true;
  if (opts.symlinks !== false) {
    try {
      fs.symlinkSync(outsideDir, escapeLink);
    } catch {
      symlinksOk = false;
    }
    try {
      fs.symlinkSync(path.join(refConfigDir, 'config-file-0.dat'), internalLink);
    } catch {
      symlinksOk = false;
    }
  }

  return {
    root,
    anchor,
    homeDir: path.join(root, 'home', 'tester'),
    pluginsDir,
    secretsDir,
    outsideDir,
    pluginDirs,
    areaDirs,
    referencePlugin: refId,
    referencePluginDir: refDir,
    escapeLink,
    escapeTargetFile: path.join(outsideDir, 'secret.txt'),
    internalLink,
    symlinksOk,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

// 构造 R 条清单规则的宽度场景：一个插件、一个能力、R 个目录根（模拟跨版本累积的目录清单）。
// 返回根目录列表与「末根下的命中文件」「深层越界文件」两条最坏路径。
export function buildWideManifestFixture(root, width) {
  const plugin = 'manifest-plugin';
  const base = path.join(root, 'home', 'tester', '.config', 'mini-desktop', 'plugins', plugin);
  const roots = [];
  for (let i = 0; i < width; i++) {
    const d = path.join(base, `dir-${String(i).padStart(4, '0')}`);
    fs.mkdirSync(d, { recursive: true });
    writeFile(path.join(d, 'entry.dat'), `v${i}`);
    roots.push(d);
  }
  // 最后一个根里的文件：线性扫描的最晚命中
  const lateHitFile = path.join(roots[width - 1], 'entry.dat');
  // 与各根共享长前缀、但落在 forbidden 兄弟目录的深层越界目标（扫描的最坏未命中）
  const forbiddenDir = path.join(base, 'forbidden');
  const deepMissFile = path.join(forbiddenDir, 'x.txt');
  writeFile(deepMissFile, 'nope');
  return { plugin, base, roots, lateHitFile, deepMissFile };
}
