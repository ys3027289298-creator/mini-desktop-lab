
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CAPABILITIES,
  createPathAcl,
  createManifestAcl,
  manifestRules,
  canonicalSegments,
  isSegmentPrefix,
  hasDotDotSegment,
  detectCaseSensitivity,
} from '../src/pathacl.mjs';
import {
  PREFIX_DEPTH,
  RULE_BOUND,
  LAYOUT,
  areaBlast,
  pluginBlast,
  registryBlast,
  candidateDepths,
  recommendedPrefixDepth,
  depthUnderPerturbation,
  choosePrefixDepth,
  ruleBoundByMaintenance,
  ruleBoundByLatency,
  fitLinear,
  withinTolerance,
} from '../src/sizing.mjs';

const identity = (p) => p;

function seededRandom(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, seed) {
  const a = [...arr];
  const rnd = seededRandom(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function mkTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ------------------------------------------------------------ 规则模型

test('规则 = 插件 × 能力 × 根：三类能力互不串权', () => {
  const acl = createPathAcl(
    [
      { plugin: 'p1', cap: 'read', root: '/srv/p1/config' },
      { plugin: 'p1', cap: 'write', root: '/srv/p1/data' },
      { plugin: 'p2', cap: 'read', root: '/srv/p2' },
    ],
    { resolve: identity },
  );
  assert.equal(acl.check({ plugin: 'p1', cap: 'read', path: '/srv/p1/config/settings.json' }).ok, true);
  // read 根只有 config：data 下的读被拒（能力×根组合是最小授权单元）
  assert.equal(acl.check({ plugin: 'p1', cap: 'read', path: '/srv/p1/data/x' }).reason, 'outside_root');
  assert.equal(acl.check({ plugin: 'p1', cap: 'write', path: '/srv/p1/data/x' }).ok, true);
  assert.equal(acl.check({ plugin: 'p1', cap: 'exec', path: '/srv/p1/bin/run' }).reason, 'no_rule');
  assert.equal(acl.check({ plugin: 'ghost', cap: 'read', path: '/srv/p2/x' }).reason, 'no_rule');
  assert.equal(acl.check({ plugin: 'p1', cap: 'delete', path: '/srv/p1/config/x' }).reason, 'bad_cap');
  // 两个引擎语义一致
  assert.equal(acl.checkScan({ plugin: 'p1', cap: 'read', path: '/srv/p1/config/a' }).ok, true);
  assert.equal(acl.checkSet({ plugin: 'p1', cap: 'read', path: '/srv/p1/config/a' }).ok, true);
});

test('前缀匹配带段边界：/data 不命中 /data2', () => {
  const acl = createPathAcl([{ plugin: 'p', cap: 'read', root: '/srv/data' }], { resolve: identity });
  assert.equal(acl.check({ plugin: 'p', cap: 'read', path: '/srv/data' }).ok, true);
  assert.equal(acl.check({ plugin: 'p', cap: 'read', path: '/srv/data/a.txt' }).ok, true);
  assert.equal(acl.check({ plugin: 'p', cap: 'read', path: '/srv/data2/x' }).reason, 'outside_root');
  assert.equal(acl.check({ plugin: 'p', cap: 'read', path: '/srv/data-evil/x' }).reason, 'outside_root');
  assert.equal(isSegmentPrefix(['a', 'b'], ['a', 'b']), true);
  assert.equal(isSegmentPrefix(['a', 'b'], ['a', 'b', 'c']), true);
  assert.equal(isSegmentPrefix(['a', 'b'], ['a', 'c']), false);
});

test('非法规则在构造期抛错', () => {
  assert.throws(() => createPathAcl([{ plugin: 'p', cap: 'delete', root: '/x' }]), /非法/);
  assert.throws(() => createPathAcl([{ cap: 'read', root: '/x' }]), /plugin/);
  assert.throws(() => createPathAcl([{ plugin: 'p', cap: 'read' }]), /root/);
  assert.deepEqual([...CAPABILITIES], ['read', 'write', 'exec']);
});

test('原始路径含 .. 段直接判 bad_path（词法硬门）', () => {
  const acl = createPathAcl([{ plugin: 'p', cap: 'read', root: '/srv/p' }], { resolve: identity });
  assert.equal(hasDotDotSegment('/srv/p/../secret'), true);
  assert.equal(acl.check({ plugin: 'p', cap: 'read', path: '/srv/p/../secret' }).reason, 'bad_path');
  assert.equal(acl.check({ plugin: 'p', cap: 'read', path: '../etc/passwd' }).reason, 'bad_path');
});

// ------------------------------------------------------------ 符号链接（真实文件系统）

test('符号链接逃逸：解析链接后比较，指向根外被拒；根内合法软链放行', (t) => {
  const tmp = mkTemp('pathacl-sym-');
  try {
    const root = path.join(tmp, 'app', 'plugins', 'p1', 'config');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'settings.json'), '{}');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET-MARKER');

    let symlinkOk = true;
    try {
      fs.symlinkSync(outside, path.join(root, 'link-out'));
      fs.symlinkSync(path.join(root, 'settings.json'), path.join(root, 'alias.json'));
      fs.symlinkSync(root, path.join(tmp, 'config-root-link'));
    } catch {
      symlinkOk = false;
    }
    if (!symlinkOk) {
      t.skip('当前环境不支持创建符号链接');
      return;
    }

    const acl = createPathAcl([{ plugin: 'p1', cap: 'read', root }]);
    const attack = path.join(root, 'link-out', 'secret.txt');

    // 旧的字符串前缀检查在这条攻击上必然放行（复现漏洞前提）
    const legacyStringPrefix = (p, r) => {
      const n = p.replace(/\\/g, '/');
      const rr = r.replace(/\/$/, '');
      return n === rr || n.startsWith(rr + '/');
    };
    assert.equal(legacyStringPrefix(attack, root), true, '夹具应复现字符串前缀误判');

    for (const engine of ['checkScan', 'checkSet']) {
      const r = acl[engine]({ plugin: 'p1', cap: 'read', path: attack });
      assert.equal(r.ok, false, `${engine} 应拦截软链逃逸`);
      assert.equal(r.reason, 'outside_root');
      assert.ok(r.realPath.endsWith(path.join('outside', 'secret.txt')), `解析到 ${r.realPath}`);
    }

    // 根内指向根内文件的软链不误伤
    const inside = acl.check({ plugin: 'p1', cap: 'read', path: path.join(root, 'alias.json') });
    assert.equal(inside.ok, true, JSON.stringify(inside));

    // 授权根本身是软链：构造期解析根，请求路径经同一链接解析后仍在界内
    const acl2 = createPathAcl([{ plugin: 'p1', cap: 'read', root: path.join(tmp, 'config-root-link') }]);
    const viaLinkRoot = acl2.check({ plugin: 'p1', cap: 'read', path: path.join(tmp, 'config-root-link', 'settings.json') });
    assert.equal(viaLinkRoot.ok, true, JSON.stringify(viaLinkRoot));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ 大小写与稳定性

test('大小写语义显式声明：不敏感卷两侧同折，敏感模式不折', () => {
  const insensitive = createPathAcl([{ plugin: 'p', cap: 'read', root: '/App/Data' }], {
    caseSensitive: false,
    resolve: identity,
  });
  assert.equal(insensitive.check({ plugin: 'p', cap: 'read', path: '/app/data/f.txt' }).ok, true);
  assert.equal(insensitive.check({ plugin: 'p', cap: 'read', path: '/APP/DATA/F.TXT' }).ok, true);
  assert.equal(canonicalSegments('/A/B', { caseSensitive: false }).join('/'), 'a/b');
  assert.deepEqual(canonicalSegments('/A/B', { caseSensitive: true }), ['A', 'B']);

  const sensitive = createPathAcl([{ plugin: 'p', cap: 'read', root: '/App/Data' }], {
    caseSensitive: true,
    resolve: identity,
  });
  const r = sensitive.check({ plugin: 'p', cap: 'read', path: '/app/data/f.txt' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'outside_root');

  // 根以预折叠小写书写，结论与原始大小写根一致（归一化在哪一侧/什么顺序发生都不翻转）
  const preFolded = createPathAcl([{ plugin: 'p', cap: 'read', root: '/app/data' }], {
    caseSensitive: false,
    resolve: identity,
  });
  assert.equal(
    preFolded.check({ plugin: 'p', cap: 'read', path: '/App/Data/F.TXT' }).ok,
    insensitive.check({ plugin: 'p', cap: 'read', path: '/App/Data/F.TXT' }).ok,
  );
});

test('稳定性：同集合校验两次同结论；规则打乱与大小写书写变化不翻转；指纹确定', () => {
  const rules = [];
  const areas = ['config', 'data', 'cache', 'logs', 'bin'];
  for (let p = 0; p < 6; p++) {
    for (const cap of CAPABILITIES) {
      for (const area of areas) {
        rules.push({ plugin: `plugin-${p}`, cap, root: `/srv/plugin-${p}/${area}` });
      }
    }
  }
  const reqs = [];
  const rnd = seededRandom(99);
  for (let i = 0; i < 120; i++) {
    const p = `plugin-${Math.floor(rnd() * 6)}`;
    const cap = CAPABILITIES[Math.floor(rnd() * 3)];
    const area = areas[Math.floor(rnd() * 5)];
    const under = rnd() > 0.25 ? area : ['etc', 'secret', 'other'][Math.floor(rnd() * 3)];
    reqs.push({ plugin: p, cap, path: `/srv/${p}/${under}/f-${i}.dat` });
  }

  const acl = createPathAcl(rules, { resolve: identity });
  const sig = (a) => reqs.map((r) => {
    const v = a.checkSet(r);
    return `${v.ok ? 1 : 0}:${v.reason ?? 'allow'}:${v.ruleId ?? ''}`;
  });
  const first = sig(acl);
  assert.deepEqual(sig(acl), first, '同一 ACL 重复校验结论必须一致');

  const baseVerdicts = reqs.map((r) => {
    const v = acl.checkSet(r);
    return `${v.ok ? 1 : 0}:${v.reason ?? 'allow'}`;
  });
  const baseFp = acl.fingerprint();
  for (const seed of [1, 2, 3, 42]) {
    const shuffledAcl = createPathAcl(shuffle(rules, seed), { resolve: identity });
    const verdicts = reqs.map((r) => {
      const v = shuffledAcl.checkSet(r);
      return `${v.ok ? 1 : 0}:${v.reason ?? 'allow'}`;
    });
    assert.deepEqual(verdicts, baseVerdicts, `种子 ${seed} 打乱规则后结论翻转`);
    assert.equal(shuffledAcl.fingerprint(), baseFp);
  }
  // 指纹只依赖规则集合
  assert.match(baseFp, /^fnv1a-[0-9a-f]{8}-90$/);
});

test('差分随机：checkScan 与 checkSet 在 3000 组随机请求上裁决一致', () => {
  const rnd = seededRandom(20261202);
  const plugins = ['pa', 'pb'];
  const areas = ['config', 'data', 'cache', 'logs', 'bin'];
  const foreign = ['etc', 'secret', 'tmp'];
  const rules = [];
  for (let i = 0; i < 40; i++) {
    rules.push({
      plugin: plugins[i % 2],
      cap: CAPABILITIES[i % 3],
      root: `/tree/${plugins[i % 2]}/${areas[Math.floor(rnd() * areas.length)]}`,
    });
  }
  const acl = createPathAcl(rules, { resolve: identity });
  for (let i = 0; i < 3000; i++) {
    const r = {
      plugin: plugins[Math.floor(rnd() * 2)],
      cap: CAPABILITIES[Math.floor(rnd() * 3)],
      path: `/tree/${plugins[Math.floor(rnd() * 2)]}/${[...areas, ...foreign][Math.floor(rnd() * 8)]}/f-${i}`,
    };
    const a = acl.checkScan(r);
    const b = acl.checkSet(r);
    assert.equal(a.ok, b.ok, `ok 分歧: ${JSON.stringify(r)} scan=${JSON.stringify(a)} set=${JSON.stringify(b)}`);
    assert.equal(a.reason ?? null, b.reason ?? null, `reason 分歧: ${JSON.stringify(r)}`);
  }
});

// ------------------------------------------------------------ 目录清单（反例）

test('目录清单模式：窄清单替代粗前缀；升级新增清单条目即覆盖新目录', () => {
  const tmp = mkTemp('pathacl-manifest-');
  try {
    const plugin = 'theme-pack';
    const base = path.join(tmp, '.config', 'mini-desktop', 'plugins', plugin);
    const cfg = path.join(base, 'config');
    const cfgV2 = path.join(base, 'config-v2');
    const data = path.join(base, 'data');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(cfg, 'settings.json'), '{}');
    fs.writeFileSync(path.join(data, 'payload.dat'), 'x');

    const acl = createManifestAcl({ plugin, dirs: [cfg], caps: ['read', 'write'] });
    assert.equal(acl.stats.rules, 2); // 1 目录 × 2 能力
    assert.equal(acl.check({ plugin, cap: 'read', path: path.join(cfg, 'settings.json') }).ok, true);
    // 没有授权整个用户目录：兄弟 data 区被拒（粗前缀的过头授权被避免）
    assert.equal(acl.check({ plugin, cap: 'read', path: path.join(data, 'payload.dat') }).reason, 'outside_root');
    assert.equal(acl.check({ plugin, cap: 'exec', path: path.join(cfg, 'run') }).reason, 'no_rule');

    // 插件升级引入 config-v2：把新目录加进清单（数据驱动），不必重画前缀
    fs.mkdirSync(cfgV2, { recursive: true });
    fs.writeFileSync(path.join(cfgV2, 'new-settings.json'), '{}');
    for (const rule of manifestRules({ plugin, dirs: [cfgV2], caps: ['read', 'write'] })) acl.addRule(rule);
    assert.equal(acl.check({ plugin, cap: 'read', path: path.join(cfgV2, 'new-settings.json') }).ok, true);
    assert.equal(acl.check({ plugin, cap: 'write', path: path.join(cfgV2, 'new-settings.json') }).ok, true);

    // 清单展开校验
    const expanded = manifestRules({ plugin: 'x', dirs: ['/a', '/b'], caps: ['read'] });
    assert.equal(expanded.length, 2);
    assert.throws(() => manifestRules({ plugin: 'x', dirs: [] }), /非空/);
    assert.throws(() => manifestRules({ plugin: 'x', dirs: ['/a'], caps: ['burn'] }), /非法/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ 两个数的模型

test('前缀层数 D=3：blast 模型在安全线内选出最浅可行深度，±20% 扰动不翻转', () => {
  assert.equal(PREFIX_DEPTH, 3);
  assert.equal(areaBlast(LAYOUT.areas.config), 7); // 4 文件 + profiles 子目录 + 2 文件
  assert.equal(areaBlast(LAYOUT.areas.data), 10); // 6 + blobs 目录 + 3
  assert.equal(pluginBlast(LAYOUT), 38);
  assert.equal(registryBlast(LAYOUT), 24 * 39); // 24 插件 × (38 后代 + 插件目录自身)
  const choice = recommendedPrefixDepth(LAYOUT);
  assert.equal(choice.depth, 3);
  assert.equal(choice.blast, 10); // 最坏区 data
  assert.equal(choice.feasible, true);
  const perturb = depthUnderPerturbation(LAYOUT, 0.2);
  assert.deepEqual(perturb.depths, { low: 3, base: 3, high: 3 });
  assert.equal(perturb.stable, true);
  // 候选表本身包含 d=0..4
  assert.deepEqual(candidateDepths(LAYOUT).map((c) => c.depth), [0, 1, 2, 3, 4]);
});

test('choosePrefixDepth 纯函数：安全线内取最浅；都不满足标 feasible:false', () => {
  const tree = [
    { depth: 0, prefix: '/', blast: 100 },
    { depth: 1, prefix: '/a', blast: 40 },
    { depth: 2, prefix: '/a/b', blast: 8 },
  ];
  assert.equal(choosePrefixDepth(tree, 16).depth, 2);
  assert.equal(choosePrefixDepth(tree, 50).depth, 1);
  const none = choosePrefixDepth(tree, 1);
  assert.equal(none.feasible, false);
  assert.equal(none.depth, 2);
});

test('规则数上界 R_max=300：维护公式与延迟反解公式互相印证且在两成带内', () => {
  assert.equal(RULE_BOUND, 300);
  assert.equal(ruleBoundByMaintenance(), 300); // 42 × 7 = 294，向上取整到 10 → 300
  assert.equal(ruleBoundByMaintenance({ maxPlugins: 10, rulesPerPlugin: 3, grid: 10 }), 30);
  assert.throws(() => ruleBoundByMaintenance({ maxPlugins: 0 }), /正数/);

  // t(R) = 2000 + 32R（ns），预算 10000 → R* = floor(8000/32) = 250
  assert.equal(ruleBoundByLatency({ budgetNs: 10000, interceptNs: 2000, slopeNsPerRule: 32 }), 250);
  const fit = fitLinear([
    { x: 1, y: 132 },
    { x: 2, y: 164 },
    { x: 3, y: 196 },
  ]);
  assert.ok(Math.abs(fit.slope - 32) < 1e-9);
  assert.ok(Math.abs(fit.intercept - 100) < 1e-9);
  // 两个独立推导（维护规模 300 vs 延迟反解 ~289）偏差 ≤20%
  const rStar = ruleBoundByLatency({ budgetNs: 2 * 9400, interceptNs: 9800, slopeNsPerRule: 32 });
  assert.ok(withinTolerance(RULE_BOUND, rStar, 0.2), `R*=${rStar} 与 R_max=${RULE_BOUND} 偏差超两成`);
});

test('卷大小写探针返回布尔语义且清理探针目录', () => {
  const r = detectCaseSensitivity(os.tmpdir());
  assert.equal(typeof r.caseSensitive, 'boolean');
  assert.equal(typeof r.caseInsensitive, 'boolean');
  assert.ok(!fs.existsSync(r.probeDir), '探针目录应已清理');
});
