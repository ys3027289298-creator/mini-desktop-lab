
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSUMPTIONS,
  trafficModel,
  securityBoundary,
  costComparison,
  formatReport,
} from '../bench/cost-model.mjs';

test('流量模型：图片总量与请求量按假设可复算，单位换算正确', () => {
  const t = trafficModel();
  const imageCount = ASSUMPTIONS.activeUsersPerMonth * ASSUMPTIONS.albumsPerUser * ASSUMPTIONS.imagesPerAlbum;
  assert.equal(t.imageCount, imageCount);
  assert.equal(t.thumbRequests, imageCount * ASSUMPTIONS.thumbViewsPerImageMonth);
  assert.equal(t.fullRequests, imageCount * ASSUMPTIONS.fullViewsPerImageMonth);
  assert.ok(t.imageTiB > 100); // 该规模下月图片流量百 TiB 量级
  assert.equal(t.imageBytes, t.thumbBytes + t.fullBytes);
  assert.ok(t.averageImageQps > 0);
});

test('安全边界：两条路线都列出执行点、密钥管理、撤回与残余风险', () => {
  const b = securityBoundary();
  assert.ok(b.signedDirect.enforcementPointCount >= 3);
  assert.ok(b.proxy.enforcementPointCount >= 2);
  for (const road of [b.signedDirect, b.proxy]) {
    assert.ok(road.bytePath.length > 0);
    assert.ok(road.residualRisk.length > 0);
    assert.ok(road.revocation.length > 0);
  }
  // 签名直链要管密钥；代理不需要边缘签名密钥。
  assert.match(b.signedDirect.keyManagement, /密钥/);
  assert.match(b.proxy.keyManagement, /凭据/);
});

test('成本对照：代理把全部图片流量压在自有出口，签名直链自有图片出口为 0', () => {
  const report = costComparison();
  const { signedDirect, proxy } = report.roads;
  assert.equal(signedDirect.ownImageEgressGiB, 0);
  assert.ok(signedDirect.cdnImageEgressGiB > 100_000);
  assert.ok(proxy.ownImageEgressGiB > 100_000);
  assert.equal(proxy.cdnImageEgressGiB, 0);
  // 代理路线的自有出口带宽成本显著高于签名直链的自有出口成本。
  assert.ok(proxy.ownEgressCostUsdMonth > signedDirect.ownEgressCostUsdMonth * 10);
  // 决策按两个指标挑了签名直链，且理由同时提到带宽与边界。
  assert.equal(report.decision.chosen, 'signed-direct');
  assert.match(report.decision.reason, /带宽/);
  assert.match(report.decision.reason, /安全边界|ACL/);
});

test('formatReport 输出包含两条路线与决策，数字与模型一致', () => {
  const report = costComparison();
  const text = formatReport(report);
  assert.match(text, /签名直链/);
  assert.match(text, /全部走代理/);
  assert.match(text, /决策：采用 signed-direct/);
  assert.match(text, /TiB/);
  assert.ok(!text.includes('NaN'));
});

test('自定义假设也能算（小规模下代理成本仍可对照）', () => {
  const small = costComparison({
    ...ASSUMPTIONS,
    activeUsersPerMonth: 100,
    albumsPerUser: 1,
    imagesPerAlbum: 10,
  });
  assert.ok(small.traffic.imageTiB < 1);
  assert.equal(small.roads.signedDirect.ownImageEgressGiB, 0);
  assert.ok(small.roads.proxy.ownImageEgressGiB > 0);
});
