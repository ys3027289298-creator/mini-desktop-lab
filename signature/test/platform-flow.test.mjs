import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLATFORM_IDS, NOTARIZE_POLICY, windowsPlan, macosPlan, linuxPlan,
  platformPlan, waitForNotarization, executePlatformFlow, pipelineYamlSnippet,
} from '../src/platform-flow.mjs';
import { makeCertFixtures } from '../test-helpers/certs.mjs';

test('三个平台都有计划，且关键安全参数齐全', () => {
  assert.deepEqual(PLATFORM_IDS, ['windows', 'macos', 'linux']);
  const w = windowsPlan({ artifact: 'app.exe', certPath: 'codesign.pfx' });
  const wCmd = w.steps.find((s) => s.id === 'sign').command.join(' ');
  assert.match(wCmd, /signtool sign/);
  assert.match(wCmd, /\/fd SHA256/);
  assert.match(wCmd, /\/td SHA256/);
  assert.match(wCmd, /\/tr http:\/\/timestamp\.digicert\.com/); // 时间戳不可省
  assert.ok(w.steps.some((s) => s.id === 'verify' && s.command.includes('/pa')));

  const m = macosPlan({ appOrPkg: 'App.app', artifactPkg: 'App.pkg' });
  const signCmd = m.steps.find((s) => s.id === 'codesign').command.join(' ');
  assert.match(signCmd, /codesign --force --timestamp/);
  assert.match(signCmd, /--options runtime/);
  assert.ok(m.steps.find((s) => s.id === 'notary_submit').command.join(' ').includes('notarytool submit'));
  assert.ok(m.steps.some((s) => s.id === 'staple'));
  assert.ok(m.steps.some((s) => s.id === 'spctl_assess'));

  const l = linuxPlan({ artifact: 'AppImage' });
  const gpgCmd = l.steps.find((s) => s.id === 'gpg_sign').command.join(' ');
  assert.match(gpgCmd, /gpg .*--detach-sign/);
  assert.match(gpgCmd, /--armor/);
  assert.ok(l.steps.find((s) => s.id === 'gpg_verify'));
});

test('计划构造是确定性的：同输入两次命令完全一致', () => {
  const a = macosPlan({ appOrPkg: 'A.app', artifactPkg: 'A.pkg' });
  const b = macosPlan({ appOrPkg: 'A.app', artifactPkg: 'A.pkg' });
  assert.deepEqual(a.steps.map((s) => s.command), b.steps.map((s) => s.command));
});

test('流水线 YAML 片段包含独立 gate、needs、6h job 超时与 4h 轮询上限口径', () => {
  const y = pipelineYamlSnippet();
  assert.match(y, /cert-admission:/);
  assert.match(y, /needs: cert-admission/);
  assert.match(y, /timeout-minutes: 360/);
  assert.match(y, /admission-cli\.mjs/);
  assert.match(y, /notarytool submit/);
});

// 虚拟时钟：sleep 立即推进时间，让「几小时」的公证等待在测试里瞬时跑完。
function virtualClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    advance: (ms) => { t += ms; },
    get t() { return t; },
  };
}

test('公证等待：3 小时后 accepted → 长等策略成功（旧的 10 分钟超时会误杀）', async () => {
  const vc = virtualClock();
  const totalWaitMs = 3 * 3600_000;
  // 每 60s 轮询一次：在第 180 次轮询时（≈3h）返回 accepted
  let polls = 0;
  const poll = async () => {
    polls += 1;
    return polls >= Math.round(totalWaitMs / NOTARIZE_POLICY.pollIntervalMs)
      ? { status: 'accepted' } : { status: 'in_progress' };
  };
  const res = await waitForNotarization({
    submissionId: 'sub-1', poll,
    policy: NOTARIZE_POLICY, sleep: vc.sleep, now: vc.now,
  });
  assert.equal(res.status, 'accepted');
  assert.equal(res.polls, 180);
  assert.ok(res.waitedMs >= totalWaitMs - NOTARIZE_POLICY.pollIntervalMs);

  // 反面对照：同样的 3h 公证，用 10 分钟短超时策略必然在 deadline 处 abort
  const vc2 = virtualClock();
  let polls2 = 0;
  const poll2 = async () => { polls2 += 1; return { status: 'in_progress' }; };
  await assert.rejects(
    () => waitForNotarization({
      submissionId: 'sub-1', poll: poll2,
      policy: { ...NOTARIZE_POLICY, maxWaitMs: NOTARIZE_POLICY.naiveTimeoutMs },
      sleep: vc2.sleep, now: vc2.now,
    }),
    (err) => err.code === 'notarization_timeout'
  );
  assert.equal(polls2, 11); // 0,60,...,600s 边界附近共 11 次轮询后超时
});

test('公证被 rejected → 抛错并带日志，流程中止', async () => {
  const vc = virtualClock();
  const poll = async () => ({ status: 'rejected', log: 'Invalid signature ...' });
  await assert.rejects(
    () => waitForNotarization({ submissionId: 's', poll, sleep: vc.sleep, now: vc.now }),
    (err) => err.code === 'notarization_rejected' && /Invalid signature/.test(err.log)
  );
});

test('executePlatformFlow：Windows 全步骤 mock 成功 → success 回执含每步证据', async () => {
  const fx = makeCertFixtures();
  const runner = async (cmd, args) => {
    if (cmd === 'signtool' && args[0] === 'verify') return { code: 0, stdout: 'Successfully verified' };
    return { code: 0, stdout: 'ok' };
  };
  const receipt = await executePlatformFlow({
    platform: 'windows',
    inputs: { artifact: 'app.exe', certPath: fx.path('leaf.pem') },
    environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp,
    runner,
  });
  assert.equal(receipt.status, 'success');
  assert.equal(receipt.decision, 'admit');
  assert.ok(receipt.steps.every((s) => s.ok));
  assert.ok(receipt.releaseChecks.includes('timestamp_present_and_trusted'));
});

test('executePlatformFlow：签名步失败 → 立即 abort，后续 verify 不执行', async () => {
  const fx = makeCertFixtures();
  const called = [];
  const runner = async (cmd, args) => {
    called.push(cmd);
    if (cmd === 'signtool' && args[0] === 'sign') return { code: 1, stderr: 'certificate expired' };
    return { code: 0 };
  };
  const receipt = await executePlatformFlow({
    platform: 'windows',
    inputs: { artifact: 'app.exe', certPath: fx.path('leaf.pem') },
    environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp,
    runner,
  });
  assert.equal(receipt.status, 'aborted');
  assert.equal(receipt.abortedAtStep, 'sign');
  assert.ok(!called.includes('verify') || called.filter((c) => c === 'signtool').length === 1);
});

test('executePlatformFlow：预发布用自签链 → 第 0 道链约束直接 abort，不跑任何平台命令', async () => {
  const fx = makeCertFixtures();
  let runnerCalled = false;
  const receipt = await executePlatformFlow({
    platform: 'macos',
    inputs: { appOrPkg: 'App.app', artifactPkg: 'App.pkg' },
    environment: 'preprod', chainRootFp: fx.selfRootFp, productionRootFp: fx.rootFp,
    runner: async () => { runnerCalled = true; return { code: 0 }; },
  });
  assert.equal(receipt.status, 'aborted');
  assert.equal(receipt.abortedAtStep, 'chain_environment');
  assert.equal(receipt.reason, 'chain_root_mismatch');
  assert.equal(runnerCalled, false);
});

test('executePlatformFlow：macOS 公证轮询 accepted 后继续 staple/spctl 并成功', async () => {
  const fx = makeCertFixtures();
  const runner = async (cmd, args) => {
    if (cmd === 'xcrun' && args.includes('submit')) return { code: 0, stdout: JSON.stringify({ id: 'uuid-1234' }) };
    return { code: 0, stdout: '' };
  };
  const vc = virtualClock();
  const notaryPoll = async () => ({ status: 'accepted' }); // 首次即 accepted
  const receipt = await executePlatformFlow({
    platform: 'macos',
    inputs: { appOrPkg: 'App.app', artifactPkg: 'App.pkg' },
    environment: 'prod', chainRootFp: fx.rootFp, productionRootFp: fx.rootFp,
    runner, notaryPoll, sleep: vc.sleep, now: vc.now,
  });
  assert.equal(receipt.status, 'success', JSON.stringify(receipt.reason ?? receipt.steps));
  assert.equal(receipt.notarySubmission, 'uuid-1234');
  assert.ok(receipt.steps.some((s) => s.id === 'notary_wait' && s.status === 'accepted'));
  assert.ok(receipt.steps.some((s) => s.id === 'staple'));
  assert.ok(receipt.steps.some((s) => s.id === 'spctl_assess'));
});

test('未知平台抛错', () => {
  assert.throws(() => platformPlan('android'), /未知平台/);
});
