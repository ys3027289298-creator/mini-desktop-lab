// 沙箱路径授权三漏洞的可复现实验脚本：
//   A. 软链绕过：复刻修复前的字符串前缀检查 vs 加固后的 realpath 检查（含真实 /etc 读取对照）
//   B. 大小写语义：本机卷探测 + /mnt/c（DrvFs，大小写不敏感）上 Data/data 同 inode 实证
//   C. TOCTOU：确定性「检查后换链」交错攻击 + worker 并发换链压力对比
//      （旧 check+open 流程的泄密率 vs openChecked fd 原子边界的逃逸数）
//   D. 风险门：同一示例清单评估两次的确定性 + P×impact 决策表
//
// 运行：node bench/sandbox-security-bench.mjs [raceDurationMs=1500]
// 产物：artifacts/sandbox-security.json（可用 BENCH_OUT 覆盖）
// 只依赖 Node 内置模块与仓库内 sandbox/src。
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPolicy,
  detectCaseSensitivity,
  isPathWithin,
  decideRoute,
  evaluateManifest,
  estimateAuditMissProbability,
  DEFAULT_TOLERANCE,
} from '../sandbox/src/sandbox.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const ARTIFACTS_DIR = path.join(REPO_ROOT, 'artifacts');
const OUT = process.env.BENCH_OUT || path.join(ARTIFACTS_DIR, 'sandbox-security.json');
const RACE_MS = Number(process.argv[2] || 1500);

const SECRET_MARKER = 'SECRET-MARKER-7f3a9c';
const GOOD_MARKER = 'GOOD-MARKER-1b9c4e';

// 修复前 sandbox.mjs 中 checkPath 的原始实现（cap 已在外部放行），原样保留作对照。
function legacyPrefixCheck(p, roots = []) {
  if (!p || p.includes('..')) return { ok: false, reason: 'bad_path' };
  const norm = p.replace(/\\/g, '/');
  const inRoot = roots.some(
    (r) => norm === r || norm.startsWith(r.replace(/\/$/, '') + '/'),
  );
  return inRoot ? { ok: true } : { ok: false, reason: 'outside_root' };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runRacePhase(phase, paths, durationMs) {
  const { target, goodStage, linkStage, goodSource, secretPath, policy, roots } = paths;
  const worker = new Worker(new URL('./race-swapper.worker.mjs', import.meta.url), {
    workerData: { target, goodStage, linkStage, goodSource, secretPath, durationMs },
  });
  const workerDone = new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  await sleep(50); // 让攻击者线程先跑起来
  const deadline = process.hrtime.bigint() + BigInt(durationMs * 1_000_000);

  let iterations = 0;
  let reads = 0;
  let escapes = 0;
  let rejections = 0;
  let errors = 0;

  while (process.hrtime.bigint() < deadline) {
    iterations += 1;
    if (phase === 'legacy-check-then-open') {
      const verdict = legacyPrefixCheck(target, roots);
      if (!verdict.ok) {
        errors += 1;
        continue;
      }
      try {
        const buf = fs.readFileSync(target);
        reads += 1;
        if (buf.includes(SECRET_MARKER)) escapes += 1;
      } catch {
        errors += 1;
      }
    } else {
      const opened = policy.openChecked('fs.read', target, roots, 'r');
      if (!opened.ok) {
        rejections += 1;
        continue;
      }
      try {
        const buf = fs.readFileSync(opened.fd);
        reads += 1;
        if (buf.includes(SECRET_MARKER)) escapes += 1;
      } catch {
        errors += 1;
      } finally {
        try {
          fs.closeSync(opened.fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  const swapper = await workerDone;
  await worker.terminate();
  return {
    phase,
    durationMs,
    iterations,
    reads,
    escapes,
    escapeRateAmongReads: reads ? Number((escapes / reads).toFixed(4)) : 0,
    rejections,
    errors,
    swapperToggles: swapper.toggles,
  };
}

function probeDrvfsCaseInsensitive() {
  // WSL DrvFs 挂载 /mnt/c 默认大小写不敏感；在 Windows 用户目录下建探针。
  const candidates = ['/mnt/c/Users/30272', '/mnt/c/Users'];
  let base = null;
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        // 选第一个可写的用户目录（排除 Public/Default）。
        if (c.endsWith('/Users')) {
          const name = fs
            .readdirSync(c, { withFileTypes: true })
            .find((d) => d.isDirectory() && !['Public', 'Default', 'Default User', 'All Users'].includes(d.name));
          if (name) base = path.join(c, name.name);
        } else {
          base = c;
        }
        if (base) break;
      }
    } catch {
      /* try next */
    }
  }
  if (!base) return { available: false, reason: 'no /mnt/c user dir' };
  let probeDir;
  try {
    probeDir = fs.mkdtempSync(path.join(base, 'sbx-case-'));
    const dataDir = path.join(probeDir, 'Data');
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, 'f.txt'), 'case-alias');
    const viaLower = path.join(probeDir, 'data', 'f.txt');
    let lowerOpens = false;
    let inoUpper;
    let inoLower;
    try {
      inoUpper = fs.statSync(path.join(dataDir, 'f.txt')).ino;
      inoLower = fs.statSync(viaLower).ino;
      lowerOpens = true;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const legacyVerdict = legacyPrefixCheck(path.join(probeDir, 'data', 'f.txt'), [dataDir]);
    return {
      available: true,
      mount: '/mnt/c (DrvFs)',
      probeDir,
      lowerCasingOpens: lowerOpens,
      sameInode: lowerOpens && inoUpper === inoLower,
      inoUpper,
      inoLower,
      legacyCaseSensitiveCheckVerdict: legacyVerdict,
      note: 'Data 与 data 在大小写不敏感卷上是同一目录、同一 inode；区分大小写的前缀检查给出 outside_root，边界语义与内核不一致。',
    };
  } catch (err) {
    return { available: false, reason: err.code || err.message };
  } finally {
    if (probeDir) fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-sec-bench-'));
  const root = path.join(work, 'plugin');
  const secretDir = path.join(work, 'secret');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(secretDir, { recursive: true });

  const secretPath = path.join(secretDir, 'secret.txt');
  fs.writeFileSync(secretPath, SECRET_MARKER + '\n');
  const goodSource = path.join(root, 'good.txt');
  fs.writeFileSync(goodSource, GOOD_MARKER + '\n');
  const target = path.join(root, 'race-target');
  fs.writeFileSync(target, GOOD_MARKER + '\n');
  const goodStage = path.join(work, 'good.stage');
  const linkStage = path.join(work, 'link.stage');

  const policy = createPolicy({ allow: ['fs.read'] });
  const evidence = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      kernel: os.release(),
      tmpdir: os.tmpdir(),
      repoRoot: REPO_ROOT,
    },
  };

  // ---- A. 软链绕过 ----
  const etcLink = path.join(root, 'etc-link');
  fs.symlinkSync('/etc', etcLink);
  const etcAttackPath = path.join(etcLink, 'passwd');
  const plantedLink = path.join(root, 'secret-link');
  fs.symlinkSync(secretDir, plantedLink);
  const plantedAttackPath = path.join(plantedLink, 'secret.txt');

  const legacyEtc = legacyPrefixCheck(etcAttackPath, [root]);
  const hardenedEtc = policy.checkPath('fs.read', etcAttackPath, [root]);
  const legacyPlanted = legacyPrefixCheck(plantedAttackPath, [root]);
  const hardenedPlanted = policy.checkPath('fs.read', plantedAttackPath, [root]);
  let legacyReadOfEtc = null;
  try {
    legacyReadOfEtc = fs.readFileSync(etcAttackPath, 'utf8').split('\n')[0].slice(0, 80);
  } catch (err) {
    legacyReadOfEtc = `read error: ${err.code}`;
  }
  const legacyPlantedContent = fs.readFileSync(plantedAttackPath, 'utf8').trim();

  evidence.symlink = {
    attack: '插件目录内放置指向 /etc 与 root 外 secret 目录的符号链接',
    legacyChecker: {
      etcVerdict: legacyEtc,
      plantedVerdict: legacyPlanted,
      actualReadOfEtcPasswdFirstLine: legacyReadOfEtc,
      actualReadOfPlantedSecret: legacyPlantedContent,
      bypassSucceeds: legacyEtc.ok === true && legacyPlanted.ok === true && legacyPlantedContent.includes(SECRET_MARKER),
    },
    hardenedChecker: {
      etcVerdict: hardenedEtc,
      plantedVerdict: hardenedPlanted,
      etcRealPath: hardenedEtc.realPath,
      plantedRealPath: hardenedPlanted.realPath,
      bypassBlocked:
        hardenedEtc.ok === false &&
        hardenedEtc.reason === 'outside_root' &&
        hardenedPlanted.ok === false &&
        hardenedPlanted.reason === 'outside_root',
    },
  };

  // 根内合法软链不应被误伤
  const innerReal = path.join(root, 'inner-real.txt');
  fs.writeFileSync(innerReal, 'inner-ok');
  const innerLink = path.join(root, 'inner-link.txt');
  fs.symlinkSync('inner-real.txt', innerLink);
  const innerVerdict = policy.checkPath('fs.read', innerLink, [root]);
  evidence.symlink.innerSymlinkStillAllowed = innerVerdict.ok === true;

  // ---- B. 大小写 ----
  const localCaseProbe = detectCaseSensitivity(work);
  evidence.case = {
    localVolumeProbe: localCaseProbe,
    drvfsProbe: probeDrvfsCaseInsensitive(),
    foldSemantics: {
      sensitive_default: {
        within: isPathWithin('/srv/Data/f', '/srv/data', { caseSensitive: true }),
        policyVerdictOnExt4StyleAlias: createPolicy({ allow: ['fs.read'], caseSensitive: true }).checkPath(
          'fs.read',
          path.join(work, 'missing-casing', 'f'),
          [path.join(work, 'Missing-Casing')],
        ).reason,
      },
      insensitive_option: {
        within: isPathWithin('/srv/Data/f', '/srv/data', { caseSensitive: false }),
      },
    },
  };

  // ---- C. 确定性 TOCTOU 交错 ----
  fs.rmSync(target, { force: true });
  fs.writeFileSync(target, GOOD_MARKER + '\n');
  const preSwapVerdict = legacyPrefixCheck(target, [root]);
  fs.rmSync(target);
  fs.symlinkSync(secretPath, target); // 检查与打开之间被攻击者换成软链
  let interleaveLegacyLeak = false;
  let interleaveLegacyContent = '';
  try {
    interleaveLegacyContent = fs.readFileSync(target, 'utf8').trim();
    interleaveLegacyLeak = interleaveLegacyContent.includes(SECRET_MARKER);
  } catch (err) {
    interleaveLegacyContent = `error: ${err.code}`;
  }
  const interleaveFixed = policy.openChecked('fs.read', target, [root], 'r');

  // fd 稳定性：先正常打开，再把路径换成软链，旧 fd 仍读原文件
  fs.rmSync(target, { force: true });
  fs.writeFileSync(target, GOOD_MARKER + '\n');
  const stableFd = policy.openChecked('fs.read', target, [root], 'r');
  fs.rmSync(target);
  fs.symlinkSync(secretPath, target);
  const fdContentAfterSwap = stableFd.ok ? fs.readFileSync(stableFd.fd, 'utf8').trim() : null;
  if (stableFd.ok) fs.closeSync(stableFd.fd);
  const reopenAfterSwap = policy.openChecked('fs.read', target, [root], 'r');

  evidence.toctouInterleave = {
    sequence: 'legacyCheck 通过 -> 攻击者 rename 换成指向 root 外 secret 的软链 -> 旧流程 open/read',
    preSwapCheckOk: preSwapVerdict.ok,
    legacyLeakedSecret: interleaveLegacyLeak,
    legacyReadContent: interleaveLegacyContent,
    fixedOpenAfterSwap: { ok: interleaveFixed.ok, reason: interleaveFixed.reason, realPath: interleaveFixed.realPath },
    fdStability: {
      openedGoodFd: stableFd.ok,
      readFromOldFdAfterPathSwap: fdContentAfterSwap,
      oldFdStillGood: fdContentAfterSwap === GOOD_MARKER,
      reopenViaPathAfterSwapBlocked: reopenAfterSwap.ok === false && reopenAfterSwap.reason === 'outside_root',
    },
  };

  // ---- D. 并发竞态压力（同步跑两个 phase；worker 在后台换链）----
  const racePaths = { target, goodStage, linkStage, goodSource, secretPath, policy, roots: [root] };
  evidence.raceStress = {};
  return runRacePhase('legacy-check-then-open', racePaths, RACE_MS)
    .then((legacyRace) => {
      evidence.raceStress['legacy-check-then-open'] = legacyRace;
      // 复位 target 为普通文件再跑 fd 阶段，保证两阶段起点一致
      try {
        fs.rmSync(target, { force: true });
      } catch {
        /* ignore */
      }
      fs.writeFileSync(target, GOOD_MARKER + '\n');
      return runRacePhase('fd-open-checked', racePaths, RACE_MS);
    })
    .then((fdRace) => {
      evidence.raceStress['fd-open-checked'] = fdRace;

      // ---- E. 风险门与确定性 ----
      const manifest = {
        tolerance: DEFAULT_TOLERANCE,
        plugins: [
          {
            id: 'builtin-editor',
            auditMissProbability: estimateAuditMissProbability({
              manualCodeReview: true,
              automatedScan: true,
              manifestLeastPrivilege: true,
              pathBypassTests: true,
              signedPackage: true,
              cleanAuditHistory: true,
            }),
            impact: 0.2,
          },
          {
            id: 'thirdparty-ai',
            auditMissProbability: estimateAuditMissProbability({ manualCodeReview: true }),
            impact: 1.0,
            declaredRoots: ['<pluginDir>/workspace'],
          },
          {
            id: 'theme-pack',
            auditMissProbability: estimateAuditMissProbability({}),
            impact: 0.5,
          },
        ],
      };
      const verdict = evaluateManifest(manifest);
      const shuffled = {
        tolerance: manifest.tolerance,
        plugins: [...manifest.plugins].reverse().map((p) => ({ ...p, ...shuffleKeys(p) })),
      };
      const verdictShuffled = evaluateManifest(shuffled);
      evidence.riskGate = {
        tolerance: DEFAULT_TOLERANCE,
        sampleManifest: manifest,
        verdict: {
          route: verdict.route,
          mustUseFd: verdict.mustUseFd,
          risk: verdict.risk,
          worstPluginId: verdict.worstPluginId,
          perPlugin: verdict.decisions.map((d) => ({ id: d.id, risk: d.risk, route: d.route })),
        },
        determinism: {
          sameResultAfterPluginReorderAndKeyReorder:
            JSON.stringify(stripForCompare(verdict)) === JSON.stringify(stripForCompare(verdictShuffled)),
          twiceDeepEqual: JSON.stringify(evaluateManifest(manifest)) === JSON.stringify(verdict),
        },
        decisionTableImpactOne: [0.001, 0.005, 0.01, 0.02, 0.05, 0.1, 0.5].map((p) => ({
          auditMissProbability: p,
          risk: p,
          route: decideRoute({ auditMissProbability: p, impact: 1, tolerance: DEFAULT_TOLERANCE }).route,
        })),
      };

      evidence.conclusion = buildConclusion(evidence);

      fs.mkdirSync(path.dirname(OUT), { recursive: true });
      fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

      // 控制台摘要
      const a = evidence.symlink;
      const c = evidence.toctouInterleave;
      const lr = evidence.raceStress['legacy-check-then-open'];
      const fr = evidence.raceStress['fd-open-checked'];
      console.log('== sandbox security bench ==');
      console.log(`A 软链: 旧检查放行=${a.legacyChecker.bypassSucceeds}（读到 ${JSON.stringify(a.legacyChecker.actualReadOfPlantedSecret)}）; 新检查拦截=${a.hardenedChecker.bypassBlocked}`);
      console.log(`B 大小写: 本机卷 caseSensitive=${localCaseProbe.caseSensitive}; DrvFs 同 inode=${evidence.case.drvfsProbe.sameInode}`);
      console.log(`C TOCTOU 交错: 旧流程泄密=${c.legacyLeakedSecret}; 新 openChecked 拦截=${c.fixedOpenAfterSwap.ok === false}; 旧 fd 换路径后仍读 GOOD=${c.fdStability.oldFdStillGood}`);
      console.log(`D 并发 ${RACE_MS}ms: 旧流程 secret 读取 ${lr.escapes}/${lr.reads}（${lr.escapeRateAmongReads * 100}%）; fd 方案 secret 读取 ${fr.escapes}/${fr.reads}，拒绝 ${fr.rejections}`);
      console.log(`E 风险门: 示例清单 route=${verdict.route} worst=${verdict.worstPluginId} risk=${verdict.risk}; 确定性=${evidence.riskGate.determinism.sameResultAfterPluginReorderAndKeyReorder}`);
      console.log(`产物: ${OUT}`);

      cleanup(work);
    })
    .catch((err) => {
      cleanup(work);
      console.error(err);
      process.exitCode = 1;
    });
}

function shuffleKeys(obj) {
  const entries = Object.entries(obj);
  for (let i = entries.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return Object.fromEntries(entries);
}

function stripForCompare(v) {
  // 只比较裁决相关的稳定字段
  return {
    route: v.route,
    mustUseFd: v.mustUseFd,
    risk: v.risk,
    worstPluginId: v.worstPluginId,
    plugins: v.plugins.map((p) => [p.id, p.auditMissProbability, p.impact, p.risk]),
  };
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

function buildConclusion(e) {
  const blocked = e.symlink.hardenedChecker.bypassBlocked;
  const raceEscapesFd = e.raceStress['fd-open-checked'].escapes;
  const det = e.riskGate.determinism.sameResultAfterPluginReorderAndKeyReorder;
  if (blocked && raceEscapesFd === 0 && det) {
    return '三条路径授权缺陷均有对应控制：realpath 后比较拦截软链逃逸；大小写语义按目标卷折叠；openChecked 以 fd 内核身份闭合 TOCTOU（并发压测 0 次 secret 泄漏）。风险门对同一清单给出确定性结论；当 P(审核漏过)×impact 超过容忍度时裁决 fd 改造路线。';
  }
  return '部分实验未达预期，见 JSON 各字段。';
}

main();
