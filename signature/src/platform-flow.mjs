// 结论 3（多平台签名流程）：
// 三个平台三套机制，但共用同一个「准入 → 签名 → 可信时间戳 → 平台公证/仓库签名 → 验签回执」骨架，
// 且预发布与生产必须使用同一套证书链（见 cert-policy.evaluateChainEnvironment）。
//
//   Windows：Authenticode（signtool），SHA256 摘要 + RFC3161 时间戳（/tr /td），签完 signtool verify /pa /all。
//   macOS  ：codesign 硬性运行时签名 + --timestamp，随后 notarytool 上传公证并【长等】结果
//            （分钟到小时级），accepted 后 stapler staple + spctl 评估；Rejected 必须拉日志并中止。
//   Linux  ：GPG 分离签名（AppImage/tarball）+ deb/rpm 仓库签名，发布 SHA256SUMS 与 detached 签名。
//
// 所有外部命令都通过注入的 runner 执行（测试/bench 用内存 mock，Linux 环境无外部依赖也能跑全流程）；
// 真实流水线里 runner 就是 child_process.spawn。流程任一步失败即 fail-closed 中止，不产出发布回执。

import { evaluateChainEnvironment } from './cert-policy.mjs';

export const PLATFORM_IDS = Object.freeze(['windows', 'macos', 'linux']);

// macOS 公证等待策略：轮询而不是短超时干等。
// 流水线 job 超时（6h）必须大于本等待上限（4h）+ 收尾余量，杜绝「等几分钟被超时杀掉」。
export const NOTARIZE_POLICY = Object.freeze({
  pollIntervalMs: 60_000, // 每 60s 用 notarytool info 查一次
  maxWaitMs: 4 * 3600_000, // 最长等 4 小时（题目：几分钟到几小时）
  ciJobTimeoutMs: 6 * 3600_000, // CI job 超时设 6h
  naiveTimeoutMs: 10 * 60_000, // 反面对照：旧写法的 10 分钟超时，长公证必被误杀
});

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 各平台的命令计划（纯数据 + 构造函数，便于评审与生成流水线）----

export function windowsPlan({
  artifact,
  certPath, // PFX/P12 路径；PFX 先经 openssl pkcs12 导出 PEM 供准入 gate 校验
  tsaUrl = 'http://timestamp.digicert.com',
  timestampHash = 'SHA256',
  digestHash = 'SHA256',
} = {}) {
  const signArgs = [
    'sign', '/fd', digestHash,
    '/td', timestampHash, '/tr', tsaUrl, // 可信 RFC3161 时间戳：不可省略
    '/f', certPath,
    // 密钥在 HSM/云 KMS 时改用 /csp 或 /kc，不在命令行传 /p 密码（会进进程列表与日志）
    artifact,
  ];
  return {
    platform: 'windows',
    steps: [
      { id: 'cert_admission', kind: 'gate', command: ['node', 'signature/src/admission-cli.mjs', '--cert-pfx', certPath], required: true },
      { id: 'sign', kind: 'sign', command: ['signtool', ...signArgs], required: true, hasTimestamp: true },
      { id: 'verify', kind: 'verify', command: ['signtool', 'verify', '/pa', '/all', artifact], required: true },
    ],
    releaseChecks: ['signature_valid', 'timestamp_present_and_trusted', 'chain_admission_passed'],
  };
}

export function macosPlan({
  appOrPkg,
  signingIdentity = 'Developer ID Application: <ORG> (<TEAMID>)',
  notaryProfile = 'NOTARY_PROFILE',
  artifactPkg,
} = {}) {
  const pkg = artifactPkg ?? appOrPkg;
  return {
    platform: 'macos',
    steps: [
      { id: 'cert_admission', kind: 'gate', command: ['node', 'signature/src/admission-cli.mjs', '--cert', 'macos-cert-chain.pem'], required: true },
      {
        id: 'codesign', kind: 'sign',
        command: ['codesign', '--force', '--timestamp', '--options', 'runtime', '--sign', signingIdentity, appOrPkg],
        required: true, hasTimestamp: true,
      },
      { id: 'codesign_verify', kind: 'verify', command: ['codesign', '--verify', '--deep', '--strict', '--verbose=2', appOrPkg], required: true },
      {
        id: 'notary_submit', kind: 'notarize',
        command: ['xcrun', 'notarytool', 'submit', pkg, '--keychain-profile', notaryProfile, '--output-format', 'json'],
        required: true,
        // 提交本身只负责上传并拿到 submission id；等待由 waitForNotarization 轮询完成
        longWait: true,
      },
      { id: 'staple', kind: 'finalize', command: ['xcrun', 'stapler', 'staple', pkg], required: true, afterNotarization: 'accepted' },
      { id: 'staple_validate', kind: 'verify', command: ['xcrun', 'stapler', 'validate', pkg], required: true },
      { id: 'spctl_assess', kind: 'verify', command: ['spctl', '-a', '-vvv', '--type', 'execute', appOrPkg], required: true },
    ],
    releaseChecks: ['codesign_valid', 'secure_timestamp', 'notarization_accepted', 'stapled', 'spctl_accepted'],
  };
}

export function linuxPlan({ artifact, checksumFile = 'SHA256SUMS', gpgKeyId = 'RELEASE_KEY_ID', repo = 'deb' } = {}) {
  const steps = [
    { id: 'checksum', kind: 'checksum', command: ['sha256sum', artifact], required: true },
    {
      id: 'gpg_sign', kind: 'sign',
      command: ['gpg', '--batch', '--yes', '--detach-sign', '--armor', '--local-user', gpgKeyId, artifact],
      required: true, hasTimestamp: false, // GPG 签名自身带签名时间；仓库元数据另走 reprepro/rpmsign
    },
    { id: 'gpg_verify', kind: 'verify', command: ['gpg', '--verify', `${artifact}.asc`, artifact], required: true },
  ];
  if (repo === 'deb') {
    steps.push({ id: 'repo_sign', kind: 'repo-sign', command: ['reprepro', 'includedeb', 'stable', artifact], required: true });
  } else if (repo === 'rpm') {
    steps.push({ id: 'rpm_sign', kind: 'repo-sign', command: ['rpm', '--addsign', artifact], required: true });
  }
  return { platform: 'linux', steps, releaseChecks: ['checksum_manifest', 'gpg_detached_signature', 'repo_metadata_signature'] };
}

export function platformPlan(platform, inputs = {}) {
  if (platform === 'windows') return windowsPlan(inputs);
  if (platform === 'macos') return macosPlan(inputs);
  if (platform === 'linux') return linuxPlan(inputs);
  throw new Error(`未知平台：${platform}`);
}

// ---- 公证等待状态机（可注入时钟/睡眠/轮询，测试与 bench 无需真的上传 Apple）----
//
// submit() 上传后返回 { id }；poll(id) 返回 { status: 'in_progress'|'accepted'|'invalid'|'rejected', log? }。
// 等待策略：固定间隔轮询，直到终态或 maxWait；绝不因短超时放弃。
export async function waitForNotarization({
  submissionId,
  poll,
  policy = NOTARIZE_POLICY,
  sleep = sleepReal,
  now = () => Date.now(),
  onPoll,
} = {}) {
  const started = now();
  const deadline = started + policy.maxWaitMs;
  let polls = 0;
  const timeline = [];

  for (;;) {
    polls += 1;
    const result = await poll(submissionId);
    const at = now() - started;
    timeline.push({ poll: polls, atMs: at, status: result.status });
    onPoll?.({ poll: polls, atMs: at, status: result.status });

    if (result.status === 'accepted') {
      return { ok: true, status: 'accepted', submissionId, polls, waitedMs: at, timeline, log: result.log ?? null };
    }
    if (result.status === 'invalid' || result.status === 'rejected') {
      const err = new Error(`公证${result.status === 'rejected' ? '被拒绝' : '无效'}：${result.log ?? '见 notarytool log'}`);
      err.code = 'notarization_rejected';
      err.log = result.log ?? null;
      err.timeline = timeline;
      throw err;
    }
    // in_progress：检查是否还在等待预算内
    if (now() >= deadline) {
      const err = new Error(`公证等待超过上限 ${policy.maxWaitMs}ms（已轮询 ${polls} 次）；流水线应把 job 超时设到 ${policy.ciJobTimeoutMs} 以上`);
      err.code = 'notarization_timeout';
      err.timeline = timeline;
      throw err;
    }
    const wait = Math.min(policy.pollIntervalMs, Math.max(0, deadline - now()));
    await sleep(wait);
  }
}

// ---- 统一流程执行器：按计划逐步跑 runner，失败即停，产出平台回执 ----
//
// runner: async (command, args, step) => { code, stdout, stderr }（生产用 spawn 包装）。
// notaryPoll: 可选，注入公证轮询；缺省时 notarize 步骤只执行提交命令（真实 CLI 的 --wait 自行等待）。
export async function executePlatformFlow({
  platform,
  inputs = {},
  environment = 'prod',
  chainRootFp,
  productionRootFp,
  testOnly = false,
  runner,
  notaryPoll,
  notaryPolicy = NOTARIZE_POLICY,
  sleep = sleepReal,
  now = () => Date.now(),
} = {}) {
  if (typeof runner !== 'function') throw new Error('executePlatformFlow 需要注入 runner');

  // 第 0 道：环境-证书链约束（预发布=生产同链；自签只许 dev 测试）。
  const chainGate = evaluateChainEnvironment({ environment, chainRootFp, productionRootFp, testOnly });
  if (chainGate.decision === 'abort') {
    return {
      platform, environment, status: 'aborted', abortedAtStep: 'chain_environment',
      reason: chainGate.reason, chainGate, steps: [],
    };
  }

  const plan = platformPlan(platform, inputs);
  const stepReceipts = [];
  let notarySubmission = null;

  for (const step of plan.steps) {
    if (step.kind === 'notarize') {
      const run = await runner(step.command[0], step.command.slice(1), step);
      const receipt = { id: step.id, kind: step.kind, command: step.command, code: run.code, ok: run.code === 0, stdout: tail(run.stdout), stderr: tail(run.stderr) };
      stepReceipts.push(receipt);
      if (run.code !== 0) {
        return abortReceipt(platform, environment, step.id, receipt, stepReceipts, `step_failed:${step.id}`);
      }
      // 从 mock/真实输出里取 submission id（mock 可在 stdout 放 JSON；取不到则用注入 id）。
      notarySubmission = extractSubmissionId(run.stdout) ?? inputs.notarySubmissionId ?? `sub-${platform}`;
      if (typeof notaryPoll === 'function') {
        try {
          const waited = await waitForNotarization({
            submissionId: notarySubmission, poll: notaryPoll, policy: notaryPolicy, sleep, now,
          });
          stepReceipts.push({
            id: 'notary_wait', kind: 'notarize-wait', ok: true,
            polls: waited.polls, waitedMs: waited.waitedMs, status: waited.status,
          });
        } catch (err) {
          return abortReceipt(platform, environment, 'notary_wait', { error: err.message, code: err.code }, stepReceipts, err.code ?? 'notarization_failed');
        }
      }
      continue;
    }

    const run = await runner(step.command[0], step.command.slice(1), step);
    const receipt = { id: step.id, kind: step.kind, command: step.command, code: run.code, ok: run.code === 0, stdout: tail(run.stdout), stderr: tail(run.stderr) };
    stepReceipts.push(receipt);
    if (run.code !== 0) {
      return abortReceipt(platform, environment, step.id, receipt, stepReceipts, `step_failed:${step.id}`);
    }
  }

  return {
    platform, environment, status: 'success', chainGate,
    notarySubmission,
    steps: stepReceipts,
    releaseChecks: plan.releaseChecks,
    decision: 'admit',
    reason: 'platform_flow_complete',
  };
}

function abortReceipt(platform, environment, stepId, receipt, steps, reason) {
  return {
    platform, environment, status: 'aborted', abortedAtStep: stepId,
    reason, steps: [...steps, receipt], decision: 'abort',
  };
}

function tail(s, n = 400) {
  return typeof s === 'string' ? (s.length > n ? s.slice(-n) : s) : '';
}

export function extractSubmissionId(stdout) {
  if (!stdout) return null;
  try {
    const obj = JSON.parse(stdout);
    return obj.id ?? obj.submissionId ?? null;
  } catch {
    const m = String(stdout).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    return m ? m[0] : null;
  }
}

// 生成流水线 YAML 片段（字符串），供 README / 仓库 .github/workflows 使用。
export function pipelineYamlSnippet() {
  return `# 独立准入闸门：单独 job，构建/签名 job 用 needs 依赖它 —— 无法从构建脚本内部绕过
cert-admission:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4
      with: { node-version: '20' }
    - name: 校验证书剩余天数（阈值 30 天）
      env:
        SIGN_CERT_PEM: \${{ secrets.SIGN_CERT_PEM }}   # PFX 先 openssl pkcs12 导出 leaf+chain PEM
      run: |
        echo "$SIGN_CERT_PEM" > cert-chain.pem
        node signature/src/admission-cli.mjs --chain cert-chain.pem --threshold-days 30 --json
        # 退出码非 0 即终止整个流水线；同时触发告警（webhook/飞书）

build-windows:
  needs: cert-admission
  runs-on: windows-latest
  steps:
    - run: node signature/src/admission-cli.mjs --cert sign-leaf.pem --threshold-days 30   # 第一道复核
    - run: signtool sign /fd SHA256 /td SHA256 /tr http://timestamp.digicert.com /f \${{ secrets.PFX }} app.exe
    - run: signtool verify /pa /all app.exe

build-macos:
  needs: cert-admission
  runs-on: macos-latest
  timeout-minutes: 360          # 公证可能数小时：job 超时 6h，内部轮询上限 4h，禁止 10 分钟短超时
  steps:
    - run: 'codesign --force --timestamp --options runtime --sign "Developer ID Application: <ORG> (<TEAMID>)" app.app'
    - run: xcrun notarytool submit app.pkg --keychain-profile NOTARY_PROFILE --wait
    - run: xcrun stapler staple app.pkg && xcrun stapler validate app.pkg
    - run: spctl -a -vvv -t execute app.app

build-linux:
  needs: cert-admission
  runs-on: ubuntu-latest
  steps:
    - run: sha256sum AppImage > SHA256SUMS
    - run: gpg --batch --yes --detach-sign --armor --local-user RELEASE_KEY_ID AppImage
    - run: gpg --verify AppImage.asc AppImage

publish:
  needs: [build-windows, build-macos, build-linux]
  steps:
    - run: 汇总三个平台的验签/公证回执，全部 success 才上传发布通道
`;
}
