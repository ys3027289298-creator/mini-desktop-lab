
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/check-package-config.mjs', import.meta.url));
const example = fileURLToPath(new URL('../examples/baked.production.json', import.meta.url));

async function runGate(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [script, ...args], { timeout: 15000 });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? String(err) };
  }
}

test('打包门禁 CLI：生产示例与构建环境一致时退出 0', async () => {
  const r = await runGate(['--app-id', 'mini-desktop', '--build-env', 'production', '--config', example]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\[config-gate\] 通过/);
  assert.match(r.stdout, /env=production/);
});

test('打包门禁 CLI：包内 env=test 但构建 production 时退出 1 并列出 env_mismatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'config-gate-'));
  try {
    const bad = join(root, 'baked.json');
    await writeFile(
      bad,
      JSON.stringify({
        appId: 'mini-desktop',
        env: 'test',
        configVersion: 'baked-test-1',
        schemaVersion: 2,
        endpoints: { api: 'https://api-test.example.com' },
      }),
    );
    const r = await runGate(['--app-id', 'mini-desktop', '--build-env', 'production', '--config', bad]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /打包配置校验失败，禁止出包/);
    assert.match(r.stderr, /env_mismatch:baked=test build=production/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('打包门禁 CLI：缺少参数时退出 2 并给出用法', async () => {
  const r = await runGate(['--build-env', 'production']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /用法/);
});
