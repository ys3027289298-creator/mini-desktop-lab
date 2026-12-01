// 沙箱路径授权安全回归：软链逃逸、大小写语义、TOCTOU 的 fd 原子边界。
// 全部在临时目录里用真实文件系统构造攻击，不 mock fs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createPolicy,
  isPathWithin,
  detectCaseSensitivity,
  authorizePath,
  openChecked,
  checkFd,
  withCheckedFd,
} from '../src/sandbox.mjs';

function tmpDir(prefix = 'sbx-sec-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function rmrf(d) {
  fs.rmSync(d, { recursive: true, force: true });
}
function real(p) {
  return fs.realpathSync(p);
}

// ---------- 1. 符号链接：解析真实路径后再比较 ----------

test('软链指向 root 外目录：checkPath 拒绝并给出真实路径', () => {
  const root = tmpDir('plugin-root-');
  const outside = tmpDir('secret-out-');
  try {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOPSECRET');
    fs.symlinkSync(outside, path.join(root, 'link'));

    const p = createPolicy({ allow: ['fs.read'] });
    const r = p.checkPath('fs.read', path.join(root, 'link', 'secret.txt'), [root]);

    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outside_root');
    assert.equal(r.realPath, path.join(real(outside), 'secret.txt'));

    // 攻击前提成立：词法路径确实在 root 字符串前缀之下（旧检查会放行）
    const lexical = path.join(root, 'link', 'secret.txt');
    assert.ok(lexical.startsWith(`${root}/`));
  } finally {
    rmrf(root);
    rmrf(outside);
  }
});

test('插件目录内 link -> /etc：真实路径落到 /etc 被拒', () => {
  const root = tmpDir('plugin-etc-');
  try {
    fs.symlinkSync('/etc', path.join(root, 'etc-link'));
    const r = createPolicy({ allow: ['fs.read'] }).checkPath(
      'fs.read',
      path.join(root, 'etc-link', 'passwd'),
      [root],
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outside_root');
    assert.equal(r.realPath, real('/etc/passwd'));
  } finally {
    rmrf(root);
  }
});

test('根内合法软链（解析后仍在 root 内）放行，不误伤', () => {
  const root = tmpDir('plugin-inner-');
  try {
    fs.writeFileSync(path.join(root, 'real.txt'), 'ok');
    fs.symlinkSync('real.txt', path.join(root, 'alias.txt'));
    const r = createPolicy({ allow: ['fs.read'] }).checkPath(
      'fs.read',
      path.join(root, 'alias.txt'),
      [root],
    );
    assert.equal(r.ok, true);
    assert.equal(r.realPath, path.join(real(root), 'real.txt'));
  } finally {
    rmrf(root);
  }
});

test('authorizePath 独立入口同样拦截软链逃逸', () => {
  const root = tmpDir('plugin-api-');
  const outside = tmpDir('secret-api-');
  try {
    fs.writeFileSync(path.join(outside, 'x'), 'x');
    fs.symlinkSync(outside, path.join(root, 'ln'));
    const r = authorizePath({
      cap: 'fs.read',
      path: path.join(root, 'ln', 'x'),
      roots: [root],
      check: (c) => createPolicy({ allow: ['fs.read'] }).check(c),
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outside_root');
  } finally {
    rmrf(root);
    rmrf(outside);
  }
});

// ---------- 2. 前缀边界与大小写语义 ----------

test('前缀按路径段边界匹配：/data 不覆盖 /data2', () => {
  assert.equal(isPathWithin('/data', '/data'), true);
  assert.equal(isPathWithin('/data/a.txt', '/data'), true);
  assert.equal(isPathWithin('/data2/a', '/data'), false);
  assert.equal(isPathWithin('/data-x', '/data'), false);
  assert.equal(isPathWithin('/', '/'), true);
  assert.equal(isPathWithin('/etc/passwd', '/'), true);
});

test('大小写不敏感策略：Data 与 data 折叠为同一边界', () => {
  const vol = tmpDir('case-vol-');
  try {
    fs.mkdirSync(path.join(vol, 'Data'));
    fs.writeFileSync(path.join(vol, 'Data', 'f.txt'), 'x');
    const grantedRoot = path.join(vol, 'Data');

    const insensitive = createPolicy({ allow: ['fs.read'], caseSensitive: false });
    const rLo = insensitive.checkPath('fs.read', path.join(vol, 'data', 'f.txt'), [grantedRoot]);
    assert.equal(rLo.ok, true, '折叠大小写后应判定在授权根内');

    const sensitive = createPolicy({ allow: ['fs.read'], caseSensitive: true });
    const rHi = sensitive.checkPath('fs.read', path.join(vol, 'data', 'f.txt'), [grantedRoot]);
    assert.equal(rHi.ok, false);
    assert.equal(rHi.reason, 'outside_root');

    // 选项别名兼容
    const viaAlias = createPolicy({ allow: ['fs.read'], caseInsensitive: true });
    assert.equal(
      viaAlias.checkPath('fs.read', path.join(vol, 'DATA', 'f.txt'), [grantedRoot]).ok,
      true,
    );

    assert.equal(isPathWithin('/srv/Data/f', '/srv/data', { caseSensitive: false }), true);
    assert.equal(isPathWithin('/srv/Data/f', '/srv/data', { caseSensitive: true }), false);
  } finally {
    rmrf(vol);
  }
});

test('detectCaseSensitivity 在 Linux 本地卷上报告大小写敏感且清理探针', () => {
  const probeBase = tmpDir('case-probe-base-');
  try {
    const d = detectCaseSensitivity(probeBase);
    assert.equal(d.caseSensitive, true);
    assert.equal(d.caseInsensitive, false);
    assert.ok(!fs.existsSync(d.probeDir)); // 临时探针目录已删除
  } finally {
    rmrf(probeBase);
  }
});

// ---------- 3. TOCTOU：原子打开 + fd 身份贯穿 ----------

test('openChecked 放行授权文件并返回可用 fd', () => {
  const root = tmpDir('fd-ok-');
  try {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'hello-fd');
    const p = createPolicy({ allow: ['fs.read'] });
    const r = p.openChecked('fs.read', file, [root], 'r');
    assert.equal(r.ok, true);
    assert.equal(typeof r.fd, 'number');
    assert.equal(fs.readFileSync(r.fd, 'utf8'), 'hello-fd');
    fs.closeSync(r.fd);
  } finally {
    rmrf(root);
  }
});

test('openChecked 对打开瞬间已是软链逃逸的路径拒绝且不交出 fd', () => {
  const root = tmpDir('fd-link-');
  const outside = tmpDir('fd-secret-');
  try {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');
    const attack = path.join(root, 'ln');
    fs.symlinkSync(path.join(outside, 'secret.txt'), attack);
    const r = openChecked('fs.read', attack, [root], 'r', {
      check: (c) => createPolicy({ allow: ['fs.read'] }).check(c),
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outside_root');
    assert.equal(r.fd, undefined);
    assert.equal(r.realPath, path.join(real(outside), 'secret.txt'));
  } finally {
    rmrf(root);
    rmrf(outside);
  }
});

test('fd 贯穿：打开后路径被替换为软链，旧 fd 仍读原授权文件', () => {
  const root = tmpDir('fd-stable-');
  const outside = tmpDir('fd-swap-secret-');
  try {
    const target = path.join(root, 'target');
    fs.writeFileSync(target, 'GOOD');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');

    const p = createPolicy({ allow: ['fs.read'] });
    const opened = p.openChecked('fs.read', target, [root], 'r');
    assert.equal(opened.ok, true);

    // 检查/打开之后攻击者替换路径名 —— 与已打开的 fd 无关
    fs.rmSync(target);
    fs.symlinkSync(path.join(outside, 'secret.txt'), target);

    assert.equal(fs.readFileSync(opened.fd, 'utf8'), 'GOOD');
    fs.closeSync(opened.fd);

    // 但重新按路径打开会命中软链并被 fd 身份复核拦下
    const reopened = p.openChecked('fs.read', target, [root], 'r');
    assert.equal(reopened.ok, false);
    assert.equal(reopened.reason, 'outside_root');
  } finally {
    rmrf(root);
    rmrf(outside);
  }
});

test('checkFd 复核直接打开的 /etc/passwd fd：根外拒绝', () => {
  const root = tmpDir('fd-check-');
  let fd;
  try {
    fd = fs.openSync('/etc/passwd', 'r');
    const r = checkFd(fd, [root]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outside_root');
    assert.equal(r.realPath, real('/etc/passwd'));
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    rmrf(root);
  }
});

test('withCheckedFd 与 policy.readFile 走 fd 完成读取', () => {
  const root = tmpDir('fd-wrap-');
  try {
    const file = path.join(root, 'b.txt');
    fs.writeFileSync(file, 'wrap-content');
    const p = createPolicy({ allow: ['fs.read'] });

    const viaWrap = withCheckedFd(
      'fs.read',
      file,
      [root],
      'r',
      (fd) => fs.readFileSync(fd, 'utf8'),
      { check: (c) => p.check(c) },
    );
    assert.equal(viaWrap.ok, true);
    assert.equal(viaWrap.value, 'wrap-content');

    const viaPolicy = p.readFile('fs.read', file, [root]);
    assert.equal(viaPolicy.ok, true);
    assert.equal(viaPolicy.data.toString('utf8'), 'wrap-content');
  } finally {
    rmrf(root);
  }
});

test('openChecked 能力门优先：未授权能力不打开任何 fd', () => {
  const root = tmpDir('fd-cap-');
  try {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'x');
    const p = createPolicy({ allow: ['fs.read'] });
    const r = p.openChecked('shell', file, [root], 'r');
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'not_allowed');
    assert.equal(r.fd, undefined);
  } finally {
    rmrf(root);
  }
});

test('坏路径与空路径返回 bad_path 而不是抛异常', () => {
  const p = createPolicy({ allow: ['fs.read'] });
  assert.equal(p.checkPath('fs.read', '', ['/data']).reason, 'bad_path');
  assert.equal(p.checkPath('fs.read', null, ['/data']).reason, 'bad_path');
  assert.equal(p.openChecked('fs.read', 'x\0y', ['/data']).reason, 'bad_path');
});
