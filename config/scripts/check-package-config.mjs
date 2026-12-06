#!/usr/bin/env node
// 打包流程配置门禁：
//   node config/scripts/check-package-config.mjs \
//     --app-id mini-desktop --build-env production \
//     --config config/examples/baked.production.json
//
// 校验包内兜底配置的环境标识必须与构建环境一致（连同 appId、版本、端点）。
// 不一致时打印全部错误并以退出码 1 失败——打包流水线据此中止，包打不出来。
// 该脚本只做校验，不联网、不执行配置里的任何内容。

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateBakedConfig } from '../src/config.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args['build-env'] || !args['config']) {
    console.error('用法: check-package-config.mjs --build-env <env> --config <baked.json> [--app-id <id>]');
    process.exit(2);
  }

  let baked;
  try {
    baked = JSON.parse(await readFile(resolve(args.config), 'utf8'));
  } catch (err) {
    console.error(`[config-gate] 无法读取兜底配置 ${args.config}: ${err.message}`);
    process.exit(1);
  }

  const result = validateBakedConfig(baked, { appId: args['app-id'], env: args['build-env'] });
  if (!result.ok) {
    console.error('[config-gate] 打包配置校验失败，禁止出包：');
    for (const error of result.errors) console.error(`  - ${error}`);
    process.exit(1);
  }

  console.log(
    `[config-gate] 通过：appId=${result.identity.appId} env=${result.identity.env} ` +
      `configVersion=${baked.configVersion} schemaVersion=${baked.schemaVersion}`,
  );
}

main().catch((err) => {
  console.error(`[config-gate] 门禁异常: ${err?.stack ?? err}`);
  process.exit(1);
});
