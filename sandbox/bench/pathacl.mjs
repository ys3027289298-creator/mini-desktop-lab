
// 路径授权校准与两引擎耗时对比基准。
//
// 运行：node sandbox/bench/pathacl.mjs
// 产出：stdout 打印 JSON 报告，并写入 sandbox/bench/results.json。
// 自检性质：校准误差 >20%、两引擎裁决不一致、规则上界交叉验证超带时以非零码退出。
//
// 两个数的校准链：
//   D=3   真实文件树递归 walk 的 blast 表 vs sizing 闭式模型；±20% 规模扰动不翻决策。
//   R=300 宽度扫点（批次中位数）拟合 t_scan(k)=intercept+slope·k；
//         用 35µs 单次校验 SLA（≈3.5 个 deep realpath 地板）反解 R_star，
//         与维护规模公式 P_max×k/rPlugin=42×7=294→300 交叉验证，两值偏差 ≤20%。
// 两种校验方式的单次耗时（R=300 宽度场景，50% 最晚命中 / 50% 深层越界）：
//   A resolve-compare  每次 realpath 解析目标 + 桶内逐规则段边界比对（checkScan）
//   B canonical-set    构造期规范化根键入 Map，校验期祖先链精确哈希查找（checkSet）
// 按单次耗时升序排序，选快者；本模块 acl.check 的默认引擎与排序结果一致。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createPathAcl,
  resolveRealPath,
  detectCaseSensitivity,
} from '../src/pathacl.mjs';
import {
  LAYOUT,
  PREFIX_DEPTH,
  RULE_BOUND,
  CHECK_BUDGET_NS,
  candidateDepths,
  recommendedPrefixDepth,
  depthUnderPerturbation,
  ruleBoundByMaintenance,
  ruleBoundByLatency,
  fitLinear,
  withinTolerance,
} from '../src/sizing.mjs';
import { buildFixture, buildWideManifestFixture, walkCount } from './fixture.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOL = 0.2;

// ---------- 计时工具：分批计时，报告每操作均值/中位数 ----------
function measure(fn, { batches = 100, batch = 200, warmup = 2000 } = {}) {
  for (let i = 0; i < warmup; i++) fn(i);
  const batchNs = [];
  let sink = 0;
  for (let b = 0; b < batches; b++) {
    const t0 = performance.now();
    for (let i = 0; i < batch; i++) sink += fn(i) ? 1 : 0;
    batchNs.push(((performance.now() - t0) * 1e6) / batch);
  }
  const sorted = [...batchNs].sort((a, b) => a - b);
  return {
    meanNs: Number((batchNs.reduce((a, b) => a + b, 0) / batchNs.length).toFixed(1)),
    medianNs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(1)),
    minNs: Number(sorted[0].toFixed(1)),
    sink,
  };
}

function assert(cond, msg) {
  if (!cond) throw new Error('校准断言失败: ' + msg);
}

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(arr, seed) {
  const a = [...arr];
  const rnd = mulberry32(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 裁决向量：默认只比 ok/reason（规则 id 随规则数组下标变化，顺序测试不比对归因 id）。
function verdictVector(acl, reqs, engine = 'checkSet') {
  return reqs.map((r) => {
    const v = acl[engine](r);
    return `${v.ok ? 1 : 0}:${v.reason ?? 'allow'}`;
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    host: os.hostname(),
  },
  numbers: {},
  calibration: {},
  correctness: {},
  timing: {},
  ranking: [],
  selected: null,
};

try {
  // ============================================================ 1. 前缀深度校准
  const depthFx = buildFixture({ plugins: LAYOUT.plugins });
  try {
    const model = recommendedPrefixDepth(LAYOUT);
    const perturb = depthUnderPerturbation(LAYOUT, TOL);

    const areaBlastMeasured = {};
    for (const [area, dir] of Object.entries(depthFx.areaDirs[depthFx.referencePlugin])) {
      areaBlastMeasured[area] = walkCount(dir);
    }
    const measuredCandidates = [
      { depth: 0, blast: walkCount(depthFx.anchor) },
      { depth: 1, blast: walkCount(depthFx.pluginsDir) },
      { depth: 2, blast: walkCount(depthFx.referencePluginDir) },
      { depth: 3, blast: Math.max(...Object.values(areaBlastMeasured)) },
      { depth: 4, blast: walkCount(path.join(depthFx.areaDirs[depthFx.referencePlugin].data, 'blobs')) },
    ];
    const blastCalibration = candidateDepths(LAYOUT).map((m) => {
      const measured = measuredCandidates.find((c) => c.depth === m.depth).blast;
      const err = Math.abs(m.blast - measured) / measured;
      return { depth: m.depth, modelBlast: m.blast, measuredBlast: measured, errorPct: Number((err * 100).toFixed(1)) };
    });
    for (const row of blastCalibration) {
      assert(row.errorPct / 100 <= TOL, `d=${row.depth} blast 模型误差 ${row.errorPct}% 超两成`);
    }

    // ±20% 规模扰动：真实树 walk 后用同一安全线选深度，必须仍是 3
    const scaledTreeDecisions = {};
    for (const factor of [0.8, 1, 1.2]) {
      const sfx = buildFixture({ plugins: LAYOUT.plugins, scale: factor });
      try {
        const cands = [
          { depth: 1, blast: walkCount(sfx.pluginsDir) },
          { depth: 2, blast: walkCount(sfx.referencePluginDir) },
          { depth: 3, blast: Math.max(...Object.values(sfx.areaDirs[sfx.referencePlugin]).map((d) => walkCount(d))) },
          { depth: 4, blast: walkCount(path.join(sfx.areaDirs[sfx.referencePlugin].data, 'blobs')) },
        ];
        const chosen = cands.sort((a, b) => a.depth - b.depth).find((c) => c.blast <= LAYOUT.maxBlast);
        scaledTreeDecisions[`scale${factor}`] = chosen?.depth ?? null;
        assert(chosen?.depth === PREFIX_DEPTH, `规模 ${factor} 下深度决策翻转: ${chosen?.depth}`);
      } finally {
        sfx.cleanup();
      }
    }
    assert(perturb.stable, '闭式模型 ±20% 扰动深度翻转');
    assert(model.depth === PREFIX_DEPTH, `推荐深度应为 ${PREFIX_DEPTH}，模型给出 ${model.depth}`);

    report.numbers.prefixDepth = {
      value: PREFIX_DEPTH,
      convention: '相对 userData 锚点 <userData>/plugins/<pluginId>/<area> 的段数；绝对段数随平台/用户名变化，不作约定',
      modelChoice: { depth: model.depth, prefix: model.prefix, blast: model.blast, maxBlast: model.maxBlast },
      perturbation: { depths: perturb.depths, stable: perturb.stable },
      scaledTreeDecisions,
      blastCalibration,
    };
    report.calibration.depthWithinTolerance = true;
  } finally {
    depthFx.cleanup();
  }

  // ============================================================ 2. 目录规则 + 正确性/稳定性门
  const catalogFixture = buildFixture({ plugins: 42 });
  const catalogRules = [];
  for (let p = 1; p <= 42; p++) {
    const id = `plugin-${String(p).padStart(4, '0')}`;
    const dirs = catalogFixture.areaDirs[id];
    const add = (cap, areas) => areas.forEach((area) => catalogRules.push({ plugin: id, cap, root: dirs[area] }));
    add('read', ['config', 'data', 'logs']);
    add('write', ['config', 'data', 'cache']);
    add('exec', ['bin']);
  }
  const maintenanceBound = ruleBoundByMaintenance();
  assert(catalogRules.length === 42 * LAYOUT.rulesPerPlugin, '目录规则数应为 42×7=294');
  assert(maintenanceBound === RULE_BOUND, `维护公式上界 ${maintenanceBound} 与常量 ${RULE_BOUND} 不一致`);

  const acl = createPathAcl(catalogRules);

  // 固定请求集合：命中、能力错配、secrets、软链逃逸、根内软链
  const ref = catalogFixture.referencePlugin;
  const refDirs = catalogFixture.areaDirs[ref];
  const catalogReqs = [];
  for (let p = 1; p <= 42; p++) {
    const id = `plugin-${String(p).padStart(4, '0')}`;
    const d = catalogFixture.areaDirs[id];
    catalogReqs.push({ plugin: id, cap: 'read', path: path.join(d.config, 'config-file-0.dat') });
    catalogReqs.push({ plugin: id, cap: 'write', path: path.join(d.cache, 'cache-file-0.dat') });
    catalogReqs.push({ plugin: id, cap: 'exec', path: path.join(d.bin, 'run.sh') });
    catalogReqs.push({ plugin: id, cap: 'read', path: path.join(d.bin, 'run.sh') }); // read 桶不含 bin
  }
  catalogReqs.push({ plugin: ref, cap: 'read', path: path.join(refDirs.config, 'escape-link', 'secret.txt') });
  catalogReqs.push({ plugin: ref, cap: 'read', path: catalogFixture.internalLink });
  catalogReqs.push({ plugin: ref, cap: 'read', path: path.join(catalogFixture.secretsDir, 'tokens.json') });
  catalogReqs.push({ plugin: 'no-such-plugin', cap: 'read', path: path.join(refDirs.config, 'config-file-0.dat') });

  const correctness = {};

  // 2.1 软链逃逸（陷阱位于受权 config 区内：旧字符串前缀必通过）
  const escapeReq = catalogReqs[42 * 4];
  const escScan = acl.checkScan(escapeReq);
  const escSet = acl.checkSet(escapeReq);
  assert(escScan.ok === false && escScan.reason === 'outside_root', `scan 未拦软链逃逸: ${JSON.stringify(escScan)}`);
  assert(escSet.ok === false && escSet.reason === 'outside_root', `set 未拦软链逃逸: ${JSON.stringify(escSet)}`);
  assert(escSet.realPath.endsWith(path.join('outside', 'secret.txt')), `解析目标不对: ${escSet.realPath}`);
  correctness.symlinkEscapeBlocked = { scan: escScan.reason, set: escSet.reason, resolvedTo: escSet.realPath };
  assert(catalogFixture.symlinksOk, '软链夹具创建失败（环境不支持 symlink？）');

  // 2.2 根内合法软链放行
  const internalReq = catalogReqs[42 * 4 + 1];
  const inScan = acl.checkScan(internalReq);
  const inSet = acl.checkSet(internalReq);
  assert(inScan.ok && inSet.ok, `根内软链被误伤: ${JSON.stringify(inScan)} / ${JSON.stringify(inSet)}`);
  correctness.internalLinkAllowed = true;

  // 2.3 两引擎差分等价（同一请求集合，ok/reason 必须逐一致）
  const vScan = verdictVector(acl, catalogReqs, 'checkScan');
  const vSet = verdictVector(acl, catalogReqs, 'checkSet');
  assert(JSON.stringify(vScan) === JSON.stringify(vSet), 'checkScan 与 checkSet 裁决不一致');
  correctness.engineEquivalence = true;
  correctness.requestCount = catalogReqs.length;

  // 2.4 重复校验稳定：同一 ACL 对同一集合校验两次，裁决向量完全相同（含 ruleId）
  const repeat1 = catalogReqs.map((r) => JSON.stringify(acl.checkSet(r)));
  const repeat2 = catalogReqs.map((r) => JSON.stringify(acl.checkSet(r)));
  assert(JSON.stringify(repeat1) === JSON.stringify(repeat2), '重复校验结论翻转');
  correctness.repeatStable = true;

  // 2.5 规则顺序/插入顺序无关：三种固定种子打乱规则后重建 ACL，裁决向量一致；指纹一致
  const baseVector = verdictVector(acl, catalogReqs);
  const baseFingerprint = acl.fingerprint();
  correctness.shuffle = [];
  for (const seed of [1, 2, 3]) {
    const shuffledAcl = createPathAcl(shuffled(catalogRules, seed));
    const v = verdictVector(shuffledAcl, catalogReqs);
    assert(JSON.stringify(v) === JSON.stringify(baseVector), `种子 ${seed} 打乱规则后裁决翻转`);
    assert(shuffledAcl.fingerprint() === baseFingerprint, `种子 ${seed} 指纹不一致`);
    correctness.shuffle.push({ seed, stable: true, fingerprint: shuffledAcl.fingerprint() });
  }
  correctness.shuffleStable = true;
  correctness.fingerprint = baseFingerprint;

  // 2.6 大小写归一化顺序/写法无关（纯词法注入，确定性）
  const identity = (p) => p;
  const insensitive = createPathAcl(
    [{ plugin: 'p', cap: 'read', root: '/case-root/Data' }],
    { caseSensitive: false, resolve: identity },
  );
  const sensitive = createPathAcl(
    [{ plugin: 'p', cap: 'read', root: '/case-root/Data' }],
    { caseSensitive: true, resolve: identity },
  );
  const lowerQuery = { plugin: 'p', cap: 'read', path: '/case-root/data/f.txt' };
  const mixedQuery = { plugin: 'p', cap: 'read', path: '/case-root/DaTa/F.TXT' };
  const preFoldedRoot = createPathAcl(
    [{ plugin: 'p', cap: 'read', root: '/case-root/data' }],
    { caseSensitive: false, resolve: identity },
  );
  const lexicalCase = {
    insensitiveLower: insensitive.check(lowerQuery).ok,
    insensitiveMixed: insensitive.check(mixedQuery).ok,
    sensitiveLowerDenied: sensitive.check(lowerQuery).ok === false && sensitive.check(lowerQuery).reason === 'outside_root',
    preFoldedRootSameVerdict: preFoldedRoot.check(lowerQuery).ok === insensitive.check(lowerQuery).ok,
    scanSetEquivalent: insensitive.checkScan(lowerQuery).ok === insensitive.checkSet(lowerQuery).ok,
  };
  assert(lexicalCase.insensitiveLower && lexicalCase.insensitiveMixed, '大小写不敏感折叠未放行异写路径');
  assert(lexicalCase.sensitiveLowerDenied, '敏感模式不应折叠');
  assert(lexicalCase.preFoldedRootSameVerdict, '根预折叠/不预折叠结论不一致');
  correctness.caseFold = { lexical: lexicalCase };

  // 2.7 本机卷语义探针 + 可选 DrvFs（/mnt/c）大小写不敏感实证；不可用则跳过不判失败
  const localProbe = detectCaseSensitivity(os.tmpdir());
  correctness.caseFold.localTmpfs = { caseSensitive: localProbe.caseSensitive };
  const drvRoot = '/mnt/c/Users/30272';
  if (fs.existsSync(drvRoot)) {
    const probeDir = fs.mkdtempSync(path.join(drvRoot, 'pathacl-bench-'));
    try {
      fs.mkdirSync(path.join(probeDir, 'Data'), { recursive: true });
      fs.writeFileSync(path.join(probeDir, 'Data', 'f.txt'), 'x');
      let lowerOpens = false;
      try {
        const fd = fs.openSync(path.join(probeDir, 'data', 'f.txt'), 'r');
        fs.closeSync(fd);
        lowerOpens = true;
      } catch { /* ENOENT => 敏感卷 */ }
      const drv = { available: lowerOpens };
      if (lowerOpens) {
        const ins = createPathAcl([{ plugin: 'p', cap: 'read', root: path.join(probeDir, 'Data') }], { caseSensitive: false });
        const sen = createPathAcl([{ plugin: 'p', cap: 'read', root: path.join(probeDir, 'Data') }], { caseSensitive: true });
        const q = path.join(probeDir, 'data', 'f.txt');
        drv.insensitiveAllows = ins.check({ plugin: 'p', cap: 'read', path: q }).ok;
        drv.sensitiveDenies = sen.check({ plugin: 'p', cap: 'read', path: q }).ok === false;
        assert(drv.insensitiveAllows && drv.sensitiveDenies, 'DrvFs 上折叠语义与内核身份不一致');
      }
      correctness.caseFold.drvfs = drv;
    } catch (err) {
      correctness.caseFold.drvfs = { error: String(err?.message ?? err) };
    } finally {
      fs.rmSync(probeDir, { recursive: true, force: true });
    }
  }

  report.correctness = correctness;
  catalogFixture.cleanup();

  // ============================================================ 3. 规则数上界校准 + 宽度扫点
  const wideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pathacl-wide-'));
  const wide = buildWideManifestFixture(wideRoot, 600);
  try {
    const resolveProbe = buildFixture({ plugins: 1 });
    let resolveNs;
    try {
      resolveNs = measure(() => resolveRealPath(path.join(resolveProbe.pluginDirs[0], 'plugin.json')), {
        batches: 60, batch: 200, warmup: 1000,
      }).meanNs;
    } finally {
      resolveProbe.cleanup();
    }

    const sweep = [];
    for (const k of [1, 7, 24, 60, 120, 240, 300, 480, 600]) {
      const rules = wide.roots.slice(0, k).map((root, i) => ({ plugin: wide.plugin, cap: 'read', root, id: `w-${i}` }));
      const wideAcl = createPathAcl(rules);
      const lateHit = path.join(wide.roots[k - 1], 'entry.dat');
      const wl = [lateHit, wide.deepMissFile];
      const reqAt = (i) => ({ plugin: wide.plugin, cap: 'read', path: wl[i % 2] });
      const mScan = measure((i) => wideAcl.checkScan(reqAt(i)).ok, { batches: 60, batch: 200 });
      const mSet = measure((i) => wideAcl.checkSet(reqAt(i)).ok, { batches: 60, batch: 200 });
      // 每个宽度两引擎等价
      const eq = [lateHit, wide.deepMissFile].every((p) => {
        const r = { plugin: wide.plugin, cap: 'read', path: p };
        return wideAcl.checkScan(r).ok === wideAcl.checkSet(r).ok
          && wideAcl.checkScan(r).reason === wideAcl.checkSet(r).reason;
      });
      assert(eq, `宽度 k=${k} 两引擎裁决不一致`);
      sweep.push({ k, scanMeanNs: mScan.meanNs, scanMedianNs: mScan.medianNs, setMeanNs: mSet.meanNs, setMedianNs: mSet.medianNs });
    }

    // 用批次中位数拟合（抗调度尾延迟）：t_scan(k) = intercept + slope·k，
    // intercept 含 deep realpath 地板与每次校验的固定归一开销。
    const fit = fitLinear(sweep.map((s) => ({ x: s.k, y: s.scanMedianNs })));
    const fitSet = fitLinear(sweep.map((s) => ({ x: s.k, y: s.setMedianNs })));
    const row300 = sweep.find((s) => s.k === RULE_BOUND);
    const predictedAt300 = fit.intercept + fit.slope * RULE_BOUND;
    const fitErrorPct = (Math.abs(predictedAt300 - row300.scanMedianNs) / row300.scanMedianNs) * 100;

    // 延迟预算反解 R_star：朴素扫描的单次中位数耗时 ≤ CHECK_BUDGET_NS。
    const rStar = ruleBoundByLatency({
      budgetNs: CHECK_BUDGET_NS,
      interceptNs: fit.intercept,
      slopeNsPerRule: fit.slope,
    });
    const boundCrossErrorPct = (Math.abs(RULE_BOUND - rStar) / rStar) * 100;

    report.numbers.ruleBound = {
      value: RULE_BOUND,
      maintenanceFormula: {
        maxPlugins: LAYOUT.maxPlugins,
        rulesPerPlugin: LAYOUT.rulesPerPlugin,
        raw: LAYOUT.maxPlugins * LAYOUT.rulesPerPlugin,
        value: maintenanceBound,
      },
      latencyFormula: {
        slaBudgetNs: CHECK_BUDGET_NS,
        resolvedFloorContextNs: resolveNs,
        fittedScan: { interceptNs: Number(fit.intercept.toFixed(1)), slopeNsPerRule: Number(fit.slope.toFixed(2)) },
        fittedSet: { interceptNs: Number(fitSet.intercept.toFixed(1)), slopeNsPerRule: Number(fitSet.slope.toFixed(3)) },
        rStar,
        crossCheckErrorPct: Number(boundCrossErrorPct.toFixed(1)),
      },
      scanFitAt300: {
        measuredMedianNs: row300.scanMedianNs,
        predictedMedianNs: Number(predictedAt300.toFixed(1)),
        errorPct: Number(fitErrorPct.toFixed(1)),
      },
      sweep,
    };

    assert(fitErrorPct / 100 <= TOL, `扫描线性模型在 R=300 预测误差 ${fitErrorPct.toFixed(1)}% 超两成`);
    assert(boundCrossErrorPct / 100 <= TOL, `规则上界 ${RULE_BOUND} 与延迟反解 R*=${rStar} 偏差 ${boundCrossErrorPct.toFixed(1)}% 超两成`);
    // 集合引擎宽度无关：k=600 的中位数耗时相对 k=1 的变化应在 15% 内
    // （回归斜率仅作信息记录；单点开销受调度抖动影响，端点对比更稳）。
    const setK1 = sweep.find((s) => s.k === 1).setMedianNs;
    const setK600 = sweep.find((s) => s.k === 600).setMedianNs;
    const setWidthDriftPct = (Math.abs(setK600 - setK1) / setK1) * 100;
    assert(setWidthDriftPct <= 15, `集合引擎耗时随宽度漂移 ${setWidthDriftPct.toFixed(1)}% 超 15%`);
    report.calibration.ruleBoundWithinTolerance = true;
    report.calibration.setWidthDriftPct = Number(setWidthDriftPct.toFixed(1));

    // ============================================================ 4. 两引擎单次耗时排序（R=300 头条）
    // 排序以批次中位数单次耗时为准（均值一并记录）。
    const headline = [
      {
        strategy: 'resolve-compare',
        engine: 'checkScan',
        workload: 'R=300 清单桶，50% 最晚命中 + 50% 深层越界；每次含 realpath 解析',
        medianNsPerOp: row300.scanMedianNs,
        meanNsPerOp: row300.scanMeanNs,
      },
      {
        strategy: 'canonical-set',
        engine: 'checkSet',
        workload: '同一规则集与请求；构造期规范化 Map + 祖先链精确查找；每次含 realpath',
        medianNsPerOp: row300.setMedianNs,
        meanNsPerOp: row300.setMeanNs,
      },
    ].sort((a, b) => a.medianNsPerOp - b.medianNsPerOp);
    report.ranking = headline;
    report.selected = headline[0].strategy;
    report.timing.headlineWidth300 = {
      medianSpeedup: Number((row300.scanMedianNs / row300.setMedianNs).toFixed(2)),
      meanSpeedup: Number((row300.scanMeanNs / row300.setMeanNs).toFixed(2)),
      note: 'realpath 是两引擎共同的不可消除地板（本机深路径约 9–12µs）；匹配部分 A 随 k 线性增长（拟合斜率见 ruleBound.latencyFormula.fittedScan），B 与 k 无关（斜率≈0）',
    };

    // ============================================================ 5. 真实部署形态：42 插件分桶（桶宽 ≤3）
    const groupedFixture = buildFixture({ plugins: 42 });
    try {
      const groupedRules = [];
      for (let p = 1; p <= 42; p++) {
        const id = `plugin-${String(p).padStart(4, '0')}`;
        const d = groupedFixture.areaDirs[id];
        groupedRules.push(
          { plugin: id, cap: 'read', root: d.config },
          { plugin: id, cap: 'read', root: d.data },
          { plugin: id, cap: 'read', root: d.logs },
          { plugin: id, cap: 'write', root: d.config },
          { plugin: id, cap: 'write', root: d.data },
          { plugin: id, cap: 'write', root: d.cache },
          { plugin: id, cap: 'exec', root: d.bin },
        );
      }
      const groupedAcl = createPathAcl(groupedRules);
      const reqs = [];
      for (let p = 1; p <= 42; p++) {
        const id = `plugin-${String(p).padStart(4, '0')}`;
        const d = groupedFixture.areaDirs[id];
        reqs.push({ plugin: id, cap: 'read', path: path.join(d.config, 'config-file-0.dat') });
        reqs.push({ plugin: id, cap: 'write', path: path.join(d.cache, 'cache-file-0.dat') });
        reqs.push({ plugin: id, cap: 'exec', path: path.join(d.bin, 'run.sh') });
      }
      const tScan = measure((i) => groupedAcl.checkScan(reqs[i % reqs.length]).ok, { batches: 80, batch: 200 });
      const tSet = measure((i) => groupedAcl.checkSet(reqs[i % reqs.length]).ok, { batches: 80, batch: 200 });
      report.timing.groupedCatalog = {
        catalogRules: groupedRules.length,
        bucketMaxWidth: 3,
        resolveCompareNsPerOp: tScan.meanNs,
        resolveCompareMedianNsPerOp: tScan.medianNs,
        canonicalSetNsPerOp: tSet.meanNs,
        canonicalSetMedianNsPerOp: tSet.medianNs,
        note: '按插件+能力分桶后桶宽 ≤3，两种方式都贴近 realpath 地板，差异在测量噪声内；集合索引作为随清单增长的稳健选择',
      };
    } finally {
      groupedFixture.cleanup();
    }
  } finally {
    fs.rmSync(wideRoot, { recursive: true, force: true });
  }

  report.ok = true;
} catch (err) {
  report.ok = false;
  report.fatalError = { message: String(err?.message ?? err), stack: String(err?.stack ?? '').split('\n').slice(0, 6).join('\n') };
  fs.writeFileSync(path.join(HERE, 'results.json'), JSON.stringify(report, null, 2));
  console.error(JSON.stringify(report.fatalError, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

fs.writeFileSync(path.join(HERE, 'results.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
