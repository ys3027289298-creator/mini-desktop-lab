// 测试/基准用的真实 X.509 证书链夹具：用本机 openssl 生成 root CA + 中间 CA + leaf，
// 以及一张自签证书（模拟开发环境自签链）。不依赖任何外部服务。
//
// 注意：证书有效期按 openssl 生成时刻写死（leaf 365 天），边界用例通过注入 now
// 相对 cert.validTo 偏移来构造（notAfter - 30d、notAfter + 1d 等），既测真实解析又确定性可复现。

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';

function run(args) {
  execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

let cached = null;

export function makeCertFixtures() {
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), 'sig-cert-'));

  // 根 CA（EC P-256，快）
  run(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-keyout', join(dir, 'root.key'), '-out', join(dir, 'root.pem'),
    '-days', '3650', '-subj', '/CN=MiniLab Test Root CA/O=MiniLab']);

  // 中间 CA
  run(['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', join(dir, 'int.key'), '-out', join(dir, 'int.csr'),
    '-subj', '/CN=MiniLab Test Intermediate CA/O=MiniLab']);
  run(['x509', '-req', '-in', join(dir, 'int.csr'),
    '-CA', join(dir, 'root.pem'), '-CAkey', join(dir, 'root.key'), '-CAcreateserial',
    '-out', join(dir, 'int.pem'), '-days', '1825', '-sha256']);

  // 签名 leaf（一年有效期，与题目「证书有效期一年」一致）
  run(['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', join(dir, 'leaf.key'), '-out', join(dir, 'leaf.csr'),
    '-subj', '/CN=minidesktop.example/O=MiniLab/OU=Release']);
  run(['x509', '-req', '-in', join(dir, 'leaf.csr'),
    '-CA', join(dir, 'int.pem'), '-CAkey', join(dir, 'int.key'), '-CAcreateserial',
    '-out', join(dir, 'leaf.pem'), '-days', '365', '-sha256']);

  // 自签 leaf（模拟「自签证书测试」反例：本机信任、用户机器不信任）
  run(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-keyout', join(dir, 'self.key'), '-out', join(dir, 'self.pem'),
    '-days', '365', '-subj', '/CN=localhost-dev/O=SelfSigned']);

  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const leafPem = read('leaf.pem');
  const intPem = read('int.pem');
  const rootPem = read('root.pem');
  const selfPem = read('self.pem');

  cached = {
    dir,
    leafPem, intPem, rootPem, selfPem,
    chainPemBundle: [leafPem, intPem, rootPem].join('\n'),
    chainPems: [leafPem, intPem, rootPem],
    selfChainPems: [selfPem],
    leafCert: new X509Certificate(leafPem),
    intCert: new X509Certificate(intPem),
    rootCert: new X509Certificate(rootPem),
    selfCert: new X509Certificate(selfPem),
    leafNotAfterMs: Date.parse(new X509Certificate(leafPem).validTo),
    leafNotBeforeMs: Date.parse(new X509Certificate(leafPem).validFrom),
    rootFp: new X509Certificate(rootPem).fingerprint256,
    selfRootFp: new X509Certificate(selfPem).fingerprint256,
    writeFile: (name, content) => writeFileSync(join(dir, name), content),
    path: (name) => join(dir, name),
  };
  return cached;
}
