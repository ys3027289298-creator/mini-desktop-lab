#!/usr/bin/env node
// 独立准入检查（方案 B 的可执行入口）：
//   node signature/src/admission-cli.mjs --chain cert-chain.pem --threshold-days 30
//   node signature/src/admission-cli.mjs --cert leaf.pem --now 2026-12-03T00:00:00Z --json
//   node signature/src/admission-cli.mjs --cert-pfx sign.pfx --pfx-password-env SIGN_CERT_PASSWORD
//
// 流水线把它作为独立 job / 签名任务的第一步调用；退出码：
//   0 = 准入通过（可以开始构建/签名）
//   2 = 校验未通过（证书剩余天数低于阈值 / 已过期 / 链断裂 / 环境链不匹配）—— 流水线必须中止并告警
//   1 = 用法或环境错误（参数缺失、证书读不出来、PFX 转换失败）

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { evaluateBuildAdmission } from './release-gate.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

// 把 PEM bundle 拆成单张证书 PEM（X509Certificate 构造器只吃第一张）。
export function splitPemCerts(text) {
  const blocks = String(text).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  return blocks && blocks.length ? blocks : [String(text)];
}

function loadChain(args) {
  if (args['cert-pfx']) {
    const pfxPath = String(args['cert-pfx']);
    const passwordEnv = String(args['pfx-password-env'] || 'SIGN_CERT_PASSWORD');
    const pass = process.env[passwordEnv] || '';
    // -nokeys 只导出证书链；密码经环境变量/ passin 传递，不出现在命令行参数里。
    const out = execFileSync('openssl', [
      'pkcs12', '-in', pfxPath, '-nokeys',
      '-passin', pass ? `env:${passwordEnv}` : 'pass:',
    ], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    return splitPemCerts(out);
  }
  const file = args.chain || args.cert;
  if (!file) throw new Error('必须提供 --chain <pem-bundle>、--cert <pem> 或 --cert-pfx <pfx>');
  return splitPemCerts(readFileSync(String(file), 'utf8'));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let chain;
  try {
    chain = loadChain(args);
  } catch (err) {
    process.stdout.write(JSON.stringify({ decision: 'abort', ok: false, kind: 'build_admission', error: `证书加载失败：${err.message}` }, null, 2) + '\n');
    process.exit(1);
  }

  const now = args.now ? (Number.isFinite(Number(args.now)) ? Number(args.now) : Date.parse(String(args.now))) : Date.now();
  if (!Number.isFinite(now)) {
    process.stderr.write(`--now 无法解析：${args.now}\n`);
    process.exit(1);
  }
  const thresholdDays = args['threshold-days'] ? Number(args['threshold-days']) : undefined;
  if (thresholdDays !== undefined && !(thresholdDays > 0)) {
    process.stderr.write(`--threshold-days 必须为正数，收到：${args['threshold-days']}\n`);
    process.exit(1);
  }

  const verdict = evaluateBuildAdmission({
    chain,
    now,
    thresholdDays,
    environment: String(args.environment || 'prod'),
    productionRootFp: args['production-root-fp'] ? String(args['production-root-fp']) : '',
    testOnly: args['test-only'] === true || args['test-only'] === 'true',
  });

  process.stdout.write(JSON.stringify(verdict, null, 2) + '\n');
  process.exit(verdict.decision === 'admit' ? 0 : 2);
}

main();
