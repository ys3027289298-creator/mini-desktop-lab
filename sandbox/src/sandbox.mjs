
// 进程沙箱：能力白名单、路径授权、参数校验、越权检测
//
// 路径授权的三条安全红线（安全评审结论，配套回归见 sandbox/test/sandbox-security.test.mjs）：
//   1. 前缀比较必须作用在「内核解析后的真实路径」上：fs.realpath 解析符号链接；
//      path.normalize 只折叠 . / ..，不解析软链——插件目录里 link -> /etc 时，
//      字符串前缀看到的仍是插件目录下的路径，实际读到的是 /etc。
//   2. 大小写语义必须与目标文件系统一致：大小写不敏感卷（Windows/macOS、WSL DrvFs）上
//      Data 与 data 是同一个目录，检查器却把它们当成两个前缀。策略需显式声明
//      caseSensitive:false（或用 detectCaseSensitivity 探测目标卷），两侧同折。
//   3. 「检查路径」与「打开文件」之间存在 TOCTOU 窗口，窗口长度由两次系统调用的间隔
//      定出，用户态压不到零，纯路径检查做不到安全。最小可信边界是「路径解析 + 打开」
//      这一个原子操作：openChecked 先 open，再用 /proc/self/fd/<fd> 复核该 fd 的内核
//      真实身份；通过后调用方全程只传 fd（fs.readFileSync(fd) 等），路径事后被换成
//      软链也与已打开的 fd 无关，窗口消失。
// 路线取舍（fd 改造 vs 依赖插件审核）的风险判据见 ./risk-decision.mjs。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export {
  decideRoute,
  decideSandboxStrategy,
  evaluateManifest,
  assessPluginManifest,
  riskScore,
  mustUseFd,
  estimateAuditMissProbability,
  REVIEW_CONTROL_WEIGHTS,
  DEFAULT_TOLERANCE,
} from './risk-decision.mjs';

const realpath = fs.realpathSync.native ?? fs.realpathSync;

// 把策略/调用选项里的大小写写法归一为布尔 caseSensitive。
// 兼容 caseSensitive / caseInsensitive / ignoreCase 三种命名。
function resolveCaseOption(options = {}, fallback = true) {
  if (options.caseSensitive !== undefined) return Boolean(options.caseSensitive);
  if (options.caseInsensitive !== undefined) return !options.caseInsensitive;
  if (options.ignoreCase !== undefined) return !options.ignoreCase;
  return fallback;
}

function foldCase(s, caseSensitive) {
  return caseSensitive ? s : s.toLowerCase();
}

// 段边界前缀包含：root=/data 命中 /data 与 /data/a.txt，不命中 /data2/x。
// 反斜杠按分隔符处理（延续旧实现 p.replace(/\\/g,'/') 的跨平台写法）。
export function isPathWithin(target, root, { caseSensitive = true } = {}) {
  if (typeof target !== 'string' || typeof root !== 'string') return false;
  if (target.length === 0 || root.length === 0) return false;
  const normalize = (p) => {
    let q = p.replace(/\\/g, '/').replace(/\/+/g, '/');
    if (q.length > 1 && q.endsWith('/')) q = q.slice(0, -1);
    return foldCase(q, caseSensitive);
  };
  const t = normalize(target);
  const r = normalize(root);
  if (r === '/') return t.startsWith('/');
  return t === r || t.startsWith(`${r}/`);
}

// 解析到内核眼中的真实路径（所有符号链接、. / .. 都被解析）。
// 目标叶子尚不存在（待创建文件）时 realpath 会 ENOENT：退化为解析「最长存在祖先」
// （祖先链里的软链仍会被 realpath 解析），再接回剩余路径段。
export function resolveRealPath(p) {
  const abs = path.resolve(p);
  try {
    return realpath.call(fs, abs);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const tail = [];
  let dir = abs;
  for (;;) {
    const parent = path.dirname(dir);
    tail.unshift(path.basename(dir));
    try {
      return path.join(realpath.call(fs, parent), ...tail);
    } catch (err) {
      if (err.code !== 'ENOENT' || parent === dir) throw err;
      dir = parent;
    }
  }
}

function resolvePathLike(p, { resolveSymlinks = true } = {}) {
  return resolveSymlinks ? resolveRealPath(p) : path.resolve(p);
}

function hasDotDotSegment(p) {
  return p.split(/[\\/]+/).some((seg) => seg === '..');
}

let probeSeq = 0;

// 探测目录所在卷的大小写语义：创建仅大小写不同的探针文件，若另一种大小写也能打开，
// 说明该卷大小写不敏感（Linux ext4/tmpfs 返回 caseSensitive:true；WSL DrvFs /mnt/c 返回 false）。
// 探测用临时目录用完即删；失败时把异常抛出，由调用方决定回退策略。
export function detectCaseSensitivity(dir = os.tmpdir()) {
  const probeDir = fs.mkdtempSync(path.join(dir, 'sandbox-case-'));
  try {
    const token = `${process.pid}-${Date.now().toString(36)}-${(probeSeq++).toString(36)}`;
    const exactName = `CaseProbe${token}`;
    fs.writeFileSync(path.join(probeDir, exactName), 'x');
    const altName = exactName.toLowerCase();
    let altOpens = false;
    try {
      const fd = fs.openSync(path.join(probeDir, altName), 'r');
      fs.closeSync(fd);
      altOpens = true;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return { dir, probeDir, caseSensitive: !altOpens, caseInsensitive: altOpens };
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

// 路径授权核心（纯检查，不打开文件）。
// 返回 { ok:true, realPath, root } 或 { ok:false, reason, ... }。
// reason 与旧版保持一致：denied / not_allowed / bad_path / outside_root。
export function authorizePath({
  cap,
  path: p,
  roots = [],
  check,
  caseSensitive = true,
  resolveSymlinks = true,
} = {}) {
  if (typeof check === 'function') {
    const capResult = check(cap);
    if (capResult && capResult.ok === false) return capResult;
  }
  if (typeof p !== 'string' || p.length === 0 || p.includes('\0')) {
    return { ok: false, reason: 'bad_path' };
  }
  // 词法硬门：显式 .. 段直接拒绝（旧契约 + 纵深防御；真实路径解析是第二道，不替代它）。
  if (hasDotDotSegment(p)) return { ok: false, reason: 'bad_path' };

  let realTarget;
  try {
    realTarget = resolvePathLike(p, { resolveSymlinks });
  } catch (err) {
    return { ok: false, reason: 'bad_path', code: err.code };
  }

  let realRoots;
  try {
    realRoots = roots.map((r) => resolvePathLike(r, { resolveSymlinks }));
  } catch (err) {
    return { ok: false, reason: 'bad_root', code: err.code };
  }

  const matchedRoot = realRoots.find((r) => isPathWithin(realTarget, r, { caseSensitive }));
  if (!matchedRoot) {
    return { ok: false, reason: 'outside_root', realPath: realTarget };
  }
  return { ok: true, realPath: realTarget, root: matchedRoot };
}

// 对一个已打开的 fd 做身份复核：/proc/self/fd/<fd> 是内核维护的魔术链接，
// 其解析结果就是 open 时内核选定的真实文件，与 fd 生命周期绑定。
export function fdRealPath(fd) {
  return realpath.call(fs, `/proc/self/fd/${fd}`);
}

export function checkFd(fd, roots = [], options = {}) {
  const caseSensitive = resolveCaseOption(options, true);
  if (!Number.isInteger(fd) || fd < 0) return { ok: false, reason: 'bad_fd' };
  let real;
  try {
    real = fdRealPath(fd);
  } catch (err) {
    return { ok: false, reason: 'bad_fd', code: err.code };
  }
  const realRoots = roots.map((r) => resolveRealPath(r));
  const matchedRoot = realRoots.find((r) => isPathWithin(real, r, { caseSensitive }));
  if (!matchedRoot) return { ok: false, reason: 'outside_root', realPath: real };
  try {
    const st = fs.fstatSync(fd);
    return { ok: true, fd, realPath: real, root: matchedRoot, dev: st.dev, ino: st.ino };
  } catch (err) {
    return { ok: false, reason: 'bad_fd', code: err.code };
  }
}

// 原子边界：打开路径并立即用 fd 的内核真实身份复核授权根。
// 复核失败会关闭 fd 并返回 outside_root；成功则把 fd 交给调用方，
// 之后所有文件操作都应基于该 fd（read/write/fstat/... 均可直接接受 fd）。
//
// 注意：flags 含 O_TRUNC/O_CREAT 等写语义时，打开本身可能产生副作用；
// 只读授权（fs.read）应使用默认 'r'。写路径的安全打开需配合 O_NOFOLLOW/
// O_CREAT|O_EXCL 等语义，属于调用方在能力声明里的责任。
export function openAuthorized({
  cap,
  path: p,
  roots = [],
  flags = 'r',
  mode,
  check,
  caseSensitive = true,
} = {}) {
  if (typeof check === 'function') {
    const capResult = check(cap);
    if (capResult && capResult.ok === false) return capResult;
  }
  if (typeof p !== 'string' || p.length === 0 || p.includes('\0')) {
    return { ok: false, reason: 'bad_path' };
  }

  let fd;
  try {
    fd = mode === undefined ? fs.openSync(p, flags) : fs.openSync(p, flags, mode);
  } catch (err) {
    return { ok: false, reason: 'open_failed', code: err.code, message: err.message };
  }

  const verdict = checkFd(fd, roots, { caseSensitive });
  if (!verdict.ok) {
    try {
      fs.closeSync(fd);
    } catch {
      /* 已关闭或无效，忽略 */
    }
    return verdict;
  }
  return verdict;
}

// 位置参数形式的 openAuthorized，便于按 (cap, path, roots, flags, options) 调用。
export function openChecked(cap, p, roots = [], flags = 'r', options = {}) {
  return openAuthorized({
    cap,
    path: p,
    roots,
    flags,
    caseSensitive: resolveCaseOption(options, true),
    check: options.check,
  });
}

// 打开 → 复核 → 在 fn(fd, info) 中完成全部基于 fd 的操作 → 关闭。
// 这是「fd 贯穿全程」的推荐用法：fn 内不得再按路径打开同一文件。
export function withCheckedFd(cap, p, roots, flags, fn, options = {}) {
  const opened = openChecked(cap, p, roots, flags, options);
  if (!opened.ok) return opened;
  try {
    const value = fn(opened.fd, opened);
    return { ok: true, value, realPath: opened.realPath, root: opened.root };
  } finally {
    try {
      fs.closeSync(opened.fd);
    } catch {
      /* ignore */
    }
  }
}

// 一次性只读：返回 { ok, data:Buffer, realPath }。
export function readFileChecked(cap, p, roots, options = {}) {
  const result = withCheckedFd(cap, p, roots, options.flags ?? 'r', (fd) => fs.readFileSync(fd), options);
  if (!result.ok) return result;
  return { ok: true, data: result.value, realPath: result.realPath, root: result.root };
}

// 参数类型校验：沙箱边界上不能信任何输入
export function checkArgs(spec, args) {
  const errors = [];
  for (const [k, t] of Object.entries(spec)) {
    const v = args?.[k];
    if (v === undefined) continue;
    if (t === 'string' && typeof v !== 'string') errors.push(k);
    if (t === 'number' && typeof v !== 'number') errors.push(k);
    if (t === 'boolean' && typeof v !== 'boolean') errors.push(k);
  }
  return { ok: errors.length === 0, bad: errors };
}

// 进程沙箱策略。
// options:
//   allow/deny       能力白/黑名单（语义与旧版一致：deny 优先；allow 非空时白名单外拒绝；
//                    allow 为空表示不设能力白名单）
//   caseSensitive    路径比较是否区分大小写，默认 true（Linux 目标卷语义）。
//                    部署到 Windows/macOS 或大小写不敏感卷时传 false，
//                    或先用 detectCaseSensitivity(root) 探测。
//   resolveSymlinks  checkPath 是否解析真实路径，默认 true（安全默认；置 false 仅用于
//                    复现旧的词法行为做对比/测试）。
export function createPolicy(options = {}) {
  const { allow = [], deny = [], resolveSymlinks = true } = options;
  // 构造选项同样兼容 caseSensitive / caseInsensitive / ignoreCase 三种命名。
  const caseSensitive = resolveCaseOption(options, true);
  const allowed = new Set(allow);
  const denied = new Set(deny);
  const securityOptions = { caseSensitive, resolveSymlinks };

  const policy = {
    check(cap) {
      if (denied.has(cap)) return { ok: false, reason: 'denied' };
      if (allowed.size && !allowed.has(cap)) return { ok: false, reason: 'not_allowed' };
      return { ok: true };
    },

    // 路径授权（加固版，签名兼容旧版）：真实路径解析 + 段边界前缀 + 目标卷大小写语义。
    // 第四参 options 可单次覆盖 { caseSensitive | caseInsensitive | ignoreCase, resolveSymlinks }。
    checkPath(cap, p, roots = [], options = {}) {
      return authorizePath({
        cap,
        path: p,
        roots,
        check: (c) => policy.check(c),
        caseSensitive: resolveCaseOption(options, securityOptions.caseSensitive),
        resolveSymlinks: options.resolveSymlinks ?? securityOptions.resolveSymlinks,
      });
    },

    // 原子「解析 + 打开 + fd 身份复核」。成功结果带 fd，后续操作基于 fd。
    openChecked(cap, p, roots = [], flags = 'r', options = {}) {
      return openChecked(cap, p, roots, flags, {
        ...options,
        caseSensitive: resolveCaseOption(options, securityOptions.caseSensitive),
        check: (c) => policy.check(c),
      });
    },

    // 复核已有 fd（例如从句柄传递链路上拿到的 fd）。
    checkFd(fd, roots = [], options = {}) {
      return checkFd(fd, roots, {
        ...options,
        caseSensitive: resolveCaseOption(options, securityOptions.caseSensitive),
      });
    },

    // 基于 fd 的一次性只读。
    readFile(cap, p, roots, options = {}) {
      return readFileChecked(cap, p, roots, {
        ...options,
        caseSensitive: resolveCaseOption(options, securityOptions.caseSensitive),
        check: (c) => policy.check(c),
      });
    },

    grant(cap) {
      denied.delete(cap);
      allowed.add(cap);
      return true;
    },
    revoke(cap) {
      allowed.delete(cap);
      denied.add(cap);
      return true;
    },

    get securityOptions() {
      return { ...securityOptions };
    },
  };

  return policy;
}
