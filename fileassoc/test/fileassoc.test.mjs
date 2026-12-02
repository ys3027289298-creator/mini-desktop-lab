
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, createSingleInstance, safePath,
  stableIdentifier, pickOwnerInstance, resolveByIdentifier,
  auditAssociations, planDeclaration, repairAssociations, applyOps,
  associationCommand, resolveCommand,
  diagnoseAssociation, diagnoseCli, compareApproaches, scoreApproaches,
} from '../src/fileassoc.mjs';

test('解析文件参数', () => {
  assert.deepEqual(parseArgs(['/tmp/a.txt']).files, ['/tmp/a.txt']);
});
test('解析连字符参数', () => {
  assert.equal(parseArgs(['--mode=dev']).flags.mode, 'dev');
});
test('布尔开关', () => {
  assert.equal(parseArgs(['--debug']).flags.debug, true);
});
test('解析协议链接', () => {
  assert.deepEqual(parseArgs(['myapp://open?id=1']).urls, ['myapp://open?id=1']);
});
test('普通位置参数', () => {
  assert.deepEqual(parseArgs(['serve']).positional, ['serve']);
});
test('空参数安全', () => {
  assert.deepEqual(parseArgs([]), { flags: {}, positional: [], files: [] });
});

test('首个实例成为主实例', () => {
  assert.equal(createSingleInstance().claim('a').primary, true);
});
test('第二个实例转发给主实例', () => {
  const s = createSingleInstance();
  s.claim('a');
  const r = s.claim('b');
  assert.equal(r.primary, false);
  assert.equal(r.forwardTo, 'a');
});
test('转发参数可被主实例取走', () => {
  const s = createSingleInstance();
  s.claim('a'); s.claim('b');
  s.forward(['--open', 'x']);
  assert.deepEqual(s.drain(), [['--open', 'x']]);
});
test('取走后队列为空', () => {
  const s = createSingleInstance();
  s.claim('a'); s.forward(['x']);
  s.drain();
  assert.deepEqual(s.drain(), []);
});

test('根目录内文件允许', () => {
  assert.equal(safePath('a/b.txt', '/data'), '/data/a/b.txt');
});
test('路径穿越被拒', () => {
  assert.equal(safePath('../../etc/passwd', '/data'), null);
});
test('绝对路径在根外被拒', () => {
  assert.equal(safePath('/etc/passwd', '/data'), null);
});
test('绝对路径在根内允许', () => {
  assert.equal(safePath('/data/x.txt', '/data'), '/data/x.txt');
});
test('空参返回 null', () => {
  assert.equal(safePath('', '/data'), null);
});

// ---- 关联声明、标识解析与诊断 ----

const MY_ID = 'com.example.myapp';
// .myproj 被别的软件抢走，.mytpl 正常指向我们
const sysState = {
  associations: {
    '.myproj': { progId: 'OtherApp.myproj' },
    '.mytpl': { progId: 'MyApp.mytpl' },
  },
  apps: {
    'MyApp.myproj': { identifier: MY_ID, path: '/opt/myapp/myapp' },
    'MyApp.mytpl': { identifier: MY_ID, path: '/opt/myapp/myapp' },
    'OtherApp.myproj': { identifier: 'com.other.app', path: '/opt/other/other' },
  },
  fs: {
    '/opt/myapp/myapp': { exists: true, readable: true },
    '/opt/other/other': { exists: true, readable: true },
  },
};
const EXTS = ['.myproj', '.mytpl'];

test('标识不随版本变化才算稳定', () => {
  assert.equal(stableIdentifier({ '1.0': MY_ID, '2.0': MY_ID }), MY_ID);
});
test('标识随版本变化等于没标识', () => {
  assert.equal(stableIdentifier({ '1.0': 'a', '2.0': 'b' }), null);
  assert.equal(stableIdentifier({}), null);
});

test('多版本共存时关联指向最后运行的版本', () => {
  const owner = pickOwnerInstance([
    { version: '2.0', installedAt: 200, lastRunAt: 150 },
    { version: '1.0', installedAt: 100, lastRunAt: 300 },
  ]);
  assert.equal(owner.version, '1.0');
});
test('都没运行过时退化为最后安装的', () => {
  const owner = pickOwnerInstance([
    { version: '1.0', installedAt: 100 },
    { version: '2.0', installedAt: 200 },
  ]);
  assert.equal(owner.version, '2.0');
});

test('体检：已正确指向数除以应指向数', () => {
  const a = auditAssociations(sysState, { extensions: EXTS, identifier: MY_ID });
  assert.equal(a.total, 2);
  assert.equal(a.ok, 1);
  assert.equal(a.rate, 0.5);
  assert.equal(a.entries.find((e) => e.ext === '.myproj').status, 'hijacked');
  assert.equal(a.entries.find((e) => e.ext === '.mytpl').status, 'ok');
});
test('未关联的扩展名记为缺失', () => {
  const a = auditAssociations(sysState, { extensions: ['.new'], identifier: MY_ID });
  assert.equal(a.entries[0].status, 'missing');
  assert.equal(a.rate, 0);
});
test('同一份系统状态重复检测两次结果相同', () => {
  const cfg = { extensions: EXTS, identifier: MY_ID };
  assert.deepEqual(auditAssociations(sysState, cfg), auditAssociations(sysState, cfg));
});

test('首次安装询问用户', () => {
  assert.equal(planDeclaration({ firstInstall: true }).action, 'ask');
  assert.equal(planDeclaration({ firstInstall: true, consent: true }).action, 'declare');
  assert.equal(planDeclaration({ firstInstall: true, consent: false }).action, 'skip');
});
test('之后不再问，但留修复入口', () => {
  const bad = auditAssociations(sysState, { extensions: EXTS, identifier: MY_ID });
  assert.equal(planDeclaration({ audit: bad }).action, 'repair');
  const good = auditAssociations(sysState, { extensions: ['.mytpl'], identifier: MY_ID });
  assert.equal(planDeclaration({ audit: good }).action, 'none');
});

test('修复只动被抢和缺失的，修完完好率为 1', () => {
  const { ops, before } = repairAssociations(sysState, {
    extensions: EXTS, identifier: MY_ID, progId: 'MyApp.myproj',
  });
  assert.equal(before, 0.5);
  assert.deepEqual(ops, [{ ext: '.myproj', from: 'OtherApp.myproj', to: 'MyApp.myproj' }]);
  const next = applyOps(sysState, ops);
  const after = auditAssociations(next, { extensions: EXTS, identifier: MY_ID });
  assert.equal(after.rate, 1);
  // 原状态不被修改
  assert.equal(sysState.associations['.myproj'].progId, 'OtherApp.myproj');
});

test('关联命令用标识而不是绝对路径', () => {
  const cmd = associationCommand(MY_ID);
  assert.equal(cmd, 'app:com.example.myapp');
  // 程序移动后系统按标识解析到新位置，关联不失效
  const moved = {
    ...sysState,
    apps: {
      ...sysState.apps,
      'MyApp.myproj': { identifier: MY_ID, path: '/home/user/green/myapp' },
      'MyApp.mytpl': { identifier: MY_ID, path: '/home/user/green/myapp' },
    },
  };
  assert.equal(resolveCommand(moved, cmd), '/home/user/green/myapp');
  assert.equal(resolveCommand(sysState, 'C:\\old\\abs\\path.exe "%1"'), null);
});
test('按标识解析当前安装位置', () => {
  assert.equal(resolveByIdentifier(sysState, MY_ID).path, '/opt/myapp/myapp');
  assert.equal(resolveByIdentifier(sysState, 'com.nobody'), null);
});

test('诊断：指向哪里、文件是否存在、权限够不够', () => {
  const d = diagnoseAssociation(sysState, '.myproj', { identifier: MY_ID });
  assert.equal(d.progId, 'OtherApp.myproj');
  assert.equal(d.ours, false);
  assert.equal(d.path, '/opt/other/other');
  assert.equal(d.exists, true);
  assert.equal(d.readable, true);
  assert.equal(d.ok, false);
});
test('诊断：目标文件丢失时报目标失效', () => {
  const broken = { ...sysState, fs: {} };
  const d = diagnoseAssociation(broken, '.mytpl', { identifier: MY_ID });
  assert.equal(d.ours, true);
  assert.equal(d.exists, false);
  assert.equal(d.ok, false);
});
test('诊断是幂等的', () => {
  const a = diagnoseAssociation(sysState, '.myproj', { identifier: MY_ID });
  const b = diagnoseAssociation(sysState, '.myproj', { identifier: MY_ID });
  assert.deepEqual(a, b);
});
test('命令行入口打印诊断文本', () => {
  const out = diagnoseCli(['--diag', '.myproj'], sysState, { identifier: MY_ID });
  assert.match(out, /\.myproj -> OtherApp\.myproj/);
  assert.match(out, /文件存在: 是/);
  assert.match(out, /被其他程序占用/);
  assert.equal(diagnoseCli(['serve'], sysState, {}), null);
});

test('两种实现按成功率与步骤数排序', () => {
  const ranked = compareApproaches([
    { kind: 'registry', successRate: 0.5, steps: 1 },
    { kind: 'protocol', successRate: 1, steps: 2 },
  ]);
  assert.equal(ranked[0].kind, 'protocol');
});
test('关联被抢时协议处理器胜出，完好时注册表关联胜出', () => {
  const bad = auditAssociations(sysState, { extensions: EXTS, identifier: MY_ID });
  assert.equal(scoreApproaches(bad)[0].kind, 'protocol');
  const good = auditAssociations(sysState, { extensions: ['.mytpl'], identifier: MY_ID });
  assert.equal(scoreApproaches(good)[0].kind, 'registry');
});
