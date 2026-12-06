
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeEnvName,
  normalizeAppId,
  resolveIdentity,
  validateBakedConfig,
  assertPackagedConfig,
  validateConfigRecord,
  validateSafeDefaults,
  SAFE_DEFAULTS,
  scanEndpointTargets,
  buildBlockPage,
  cacheRelativePath,
  cacheScopeKey,
  createMemoryCacheStore,
  createFileCacheStore,
  resolveConfig,
  renderBlockPageHtml,
  fetchRemoteConfig,
  buildCenterUrl,
  loadStartupConfig,
  chooseArchitecture,
  IMPLEMENTED_ARCHITECTURE,
  isValidEndpointValue,
  DEFAULT_SUPPORT_CONTACT,
} from '../src/config.mjs';

const exampleBakedUrl = new URL('../examples/baked.production.json', import.meta.url);

const prodBaked = {
  appId: 'mini-desktop',
  env: 'production',
  configVersion: 'baked-prod-1',
  schemaVersion: 3,
  endpoints: {
    configCenter: 'https://config-center.example.com/v1',
    api: 'https://api.example.com',
    database: 'db-prod.example.com:5432',
  },
};

const prodRemote = {
  appId: 'mini-desktop',
  env: 'production',
  configVersion: 'remote-20261207-1',
  schemaVersion: 3,
  endpoints: { configCenter: 'https://cc.example.com/v1', api: 'https://api.example.com' },
};

const testRecord = {
  appId: 'mini-desktop',
  env: 'test',
  configVersion: 'test-cfg-1',
  schemaVersion: 2,
  endpoints: { api: 'https://api-test.example.com' },
};

test('环境别名确定性归一化', () => {
  assert.equal(normalizeEnvName('PROD'), 'production');
  assert.equal(normalizeEnvName('prod'), 'production');
  assert.equal(normalizeEnvName('qa'), 'test');
  assert.equal(normalizeEnvName('pre'), 'staging');
  assert.equal(normalizeEnvName('mars'), null);
  assert.equal(normalizeEnvName(null), null);
});

test('应用标识做白名单字符清洗', () => {
  assert.equal(normalizeAppId('Mini-Desktop'), 'mini-desktop');
  assert.equal(normalizeAppId('../../etc'), null);
  assert.equal(normalizeAppId('bad app'), null);
  assert.equal(normalizeAppId(123), null);
});

test('启动身份聚合 appId 与环境并报全部错误', () => {
  assert.deepEqual(resolveIdentity({ appId: 'mini-desktop', env: 'production' }).errors, []);
  const bad = resolveIdentity({ appId: '../x', env: 'never' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes('invalid_app_id'));
  assert.ok(bad.errors.some((e) => e.startsWith('unknown_env:')));
});

test('缓存目录由应用标识加环境名隔离，正式版与测试版不共用', () => {
  const prodPath = cacheRelativePath('mini-desktop', 'production');
  const testPath = cacheRelativePath('mini-desktop', 'test');
  assert.equal(prodPath, 'mini-desktop/production/config-last-good.json');
  assert.equal(testPath, 'mini-desktop/test/config-last-good.json');
  assert.notEqual(prodPath, testPath);
  assert.equal(cacheScopeKey('mini-desktop', 'production'), 'mini-desktop/production');
  assert.notEqual(cacheScopeKey('mini-desktop', 'production'), cacheScopeKey('mini-desktop', 'test'));
});

test('非法身份不能生成缓存路径（防路径穿越）', () => {
  assert.throws(() => cacheRelativePath('../etc', 'production'), /BAD_CACHE_IDENTITY|缓存作用域身份非法/);
});

test('打包门禁：环境标识与构建环境一致才通过', () => {
  const result = validateBakedConfig(prodBaked, { appId: 'mini-desktop', env: 'production' });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.identity.env, 'production');
  assert.doesNotThrow(() => assertPackagedConfig(prodBaked, { appId: 'mini-desktop', env: 'production' }));
});

test('打包门禁：包内是测试环境而构建的是正式版时拒绝出包（事故闸门）', () => {
  const wrong = { ...prodBaked, env: 'test', configVersion: 'baked-test-1' };
  const result = validateBakedConfig(wrong, { appId: 'mini-desktop', env: 'production' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('env_mismatch:baked=test build=production')));
  assert.throws(
    () => assertPackagedConfig(wrong, { appId: 'mini-desktop', env: 'production' }),
    (err) => err.code === 'PACKAGED_CONFIG_INVALID' && /env_mismatch/.test(err.message),
  );
});

test('打包门禁：缺环境标识、缺版本、缺端点、schema 非法都拦截', () => {
  assert.equal(validateBakedConfig({ ...prodBaked, env: undefined }, { env: 'production' }).ok, false);
  assert.equal(validateBakedConfig({ ...prodBaked, configVersion: '' }, { env: 'production' }).ok, false);
  assert.equal(validateBakedConfig({ ...prodBaked, schemaVersion: 0 }, { env: 'production' }).ok, false);
  assert.equal(validateBakedConfig({ ...prodBaked, endpoints: {} }, { env: 'production' }).ok, false);
  assert.equal(validateBakedConfig(null, { env: 'production' }).ok, false);
});

test('仓库自带的生产示例兜底配置通过门禁，改成 test 即失败', async () => {
  const raw = JSON.parse(await readFile(fileURLToPath(exampleBakedUrl), 'utf8'));
  assert.equal(validateBakedConfig(raw, { appId: 'mini-desktop', env: 'production' }).ok, true);
  const mutated = { ...raw, env: 'test' };
  assert.equal(validateBakedConfig(mutated, { appId: 'mini-desktop', env: 'production' }).ok, false);
});

test('安全默认值不指向任何真实环境（无 env、无端点）', () => {
  assert.equal(validateSafeDefaults(SAFE_DEFAULTS).ok, true);
  assert.deepEqual(scanEndpointTargets(SAFE_DEFAULTS), []);
});

test('开发期指向测试库的旧默认值会被安全检查识别为违规', () => {
  const devDefault = { env: 'test', endpoints: { database: 'test-db.internal:5432' } };
  const result = validateSafeDefaults(devDefault);
  assert.equal(result.ok, false);
  assert.ok(result.violations.some((v) => v.startsWith('defaults_env_must_be_null')));
  assert.ok(result.violations.some((v) => v.includes('database=test-db.internal:5432')));
});

test('记录校验：跨环境记录即使来自缓存也不放行', () => {
  const result = validateConfigRecord(testRecord, {
    expectedEnv: 'production',
    expectedAppId: 'mini-desktop',
    supportedSchema: 3,
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('env_mismatch:record=test expected=production')));
});

test('记录校验：schema 比客户端新时硬拒（老客户端不读新字段）', () => {
  const tooNew = { ...prodRemote, schemaVersion: 9 };
  const result = validateConfigRecord(tooNew, { expectedEnv: 'production', supportedSchema: 3 });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('schema_too_new')));
});

test('记录校验：未知字段只告警不判死（前向兼容不崩）', () => {
  const withUnknown = { ...prodRemote, brandNewFlag: true, futureSection: { x: 1 } };
  const result = validateConfigRecord(withUnknown, { expectedEnv: 'production', supportedSchema: 3 });
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some((w) => w.includes('unknown_fields:brandNewFlag')));
  assert.deepEqual(result.unknownFields.sort(), ['brandNewFlag', 'futureSection']);
});

test('端点值接受 URL 与 host:port，拒绝空白和垃圾', () => {
  assert.equal(isValidEndpointValue('db-prod.example.com:5432'), true);
  assert.equal(isValidEndpointValue('https://cc.example.com/v1'), true);
  assert.equal(isValidEndpointValue('api.example.com'), true);
  assert.equal(isValidEndpointValue('not a host'), false);
  assert.equal(isValidEndpointValue(''), false);
  assert.equal(isValidEndpointValue(42), false);
});

test('解析链：远端配置命中即启动并标记需要回写缓存', () => {
  const d = resolveConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    remote: { ok: true, record: prodRemote },
  });
  assert.equal(d.ok, true);
  assert.equal(d.decision, 'start');
  assert.equal(d.source, 'remote');
  assert.equal(d.env, 'production');
  assert.equal(d.configVersion, 'remote-20261207-1');
  assert.equal(d.shouldPersistCache, true);
});

test('解析链：远端超时但隔离缓存有效时用缓存启动', () => {
  const d = resolveConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    remote: { ok: false, reason: 'timeout' },
    cache: { record: prodRemote },
  });
  assert.equal(d.ok, true);
  assert.equal(d.source, 'cache');
  assert.equal(d.configVersion, 'remote-20261207-1');
});

test('解析链：中心超时且无缓存时用打包兜底生产配置启动（体验修复）', () => {
  const d = resolveConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    remote: { ok: false, reason: 'timeout' },
    packaged: { record: prodBaked },
  });
  assert.equal(d.ok, true);
  assert.equal(d.source, 'packaged');
  assert.equal(d.env, 'production');
  assert.equal(d.configVersion, 'baked-prod-1');
});

test('解析链：所有来源都失败时阻断并给出带联系人的错误页', () => {
  const d = resolveConfig({ appId: 'mini-desktop', env: 'production', supportedSchema: 3 });
  assert.equal(d.ok, false);
  assert.equal(d.decision, 'block');
  assert.equal(d.reason, 'all_sources_failed');
  assert.equal(d.errorPage.kind, 'config-block');
  assert.match(d.errorPage.code, /^CONFIG_START_BLOCKED_ALL_SOURCES_FAILED$/);
  assert.ok(d.errorPage.contact.email.includes('@'));
  assert.ok(d.errorPage.actions.some((a) => a.id === 'contact-support'));
  // 安全默认值作为最后探针被尝试，但它过不了校验——不会偷偷连上任何环境
  assert.equal(d.tried.at(-1).source, 'defaults');
  assert.equal(d.tried.at(-1).status, 'rejected');
  const html = renderBlockPageHtml(d.errorPage);
  assert.ok(html.includes(DEFAULT_SUPPORT_CONTACT.team));
  assert.ok(html.includes(DEFAULT_SUPPORT_CONTACT.email));
  assert.ok(html.includes('CONFIG_START_BLOCKED_ALL_SOURCES_FAILED'));
});

test('解析链：构建身份本身非法时阻断，原因可区分', () => {
  const d = resolveConfig({ appId: '../x', env: 'mars' });
  assert.equal(d.decision, 'block');
  assert.equal(d.reason, 'bad_build_identity');
  assert.equal(d.errorPage.code, 'CONFIG_START_BLOCKED_BAD_BUILD_IDENTITY');
});

test('解析链：正式版读到测试环境缓存时拒绝并降级到打包生产配置', () => {
  const d = resolveConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    remote: { ok: false, reason: 'timeout' },
    cache: { record: testRecord },
    packaged: { record: prodBaked },
  });
  assert.equal(d.ok, true);
  assert.equal(d.source, 'packaged');
  const cacheTry = d.tried.find((t) => t.source === 'cache');
  assert.equal(cacheTry.status, 'rejected');
  assert.ok(cacheTry.reason.includes('env_mismatch'));
});

test('解析链：远端返回过新 schema 时客户端硬拒并降级', () => {
  const tooNew = { ...prodRemote, schemaVersion: 9 };
  const d = resolveConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    remote: { ok: true, record: tooNew },
    packaged: { record: prodBaked },
  });
  assert.equal(d.source, 'packaged');
  assert.ok(d.tried.find((t) => t.source === 'remote').reason.includes('schema_too_new'));
});

test('确定性：同一次启动快照重放两次得到完全相同的判定', () => {
  const snapshot = {
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    remote: { ok: false, reason: 'timeout' },
    cache: { record: prodRemote },
    packaged: { record: prodBaked },
  };
  const first = resolveConfig(snapshot);
  const second = resolveConfig(structuredClone(snapshot));
  assert.deepEqual(second, first);

  const blockSnapshot = { appId: 'mini-desktop', env: 'production', supportedSchema: 3 };
  assert.deepEqual(resolveConfig(blockSnapshot), resolveConfig(structuredClone(blockSnapshot)));

  // 再对一组不同来源组合重放，全部稳定
  const variants = [
    { remote: { ok: true, record: prodRemote } },
    { remote: { ok: false, reason: 'network_error' }, packaged: { record: prodBaked } },
    { cache: { record: testRecord }, packaged: { record: prodBaked } },
  ];
  for (const extra of variants) {
    const snap = { appId: 'mini-desktop', env: 'production', supportedSchema: 3, ...extra };
    assert.deepEqual(resolveConfig(snap), resolveConfig(structuredClone(snap)));
  }
});

test('装配：首次远端成功写隔离缓存，第二次中心超时走缓存', async () => {
  const store = createMemoryCacheStore();
  const d1 = await loadStartupConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    fetchRemote: async () => ({ ok: true, record: prodRemote }),
    cacheStore: store,
  });
  assert.equal(d1.source, 'remote');
  assert.deepEqual(store.keys(), ['mini-desktop/production/config-last-good.json']);

  const d2 = await loadStartupConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    fetchRemote: async () => ({ ok: false, reason: 'timeout' }),
    cacheStore: store,
  });
  assert.equal(d2.source, 'cache');
  assert.equal(d2.configVersion, 'remote-20261207-1');
});

test('装配：打包兜底命中后补种缓存，且测试作用域读不到正式版缓存', async () => {
  const store = createMemoryCacheStore();
  const d = await loadStartupConfig({
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    fetchRemote: async () => ({ ok: false, reason: 'timeout' }),
    cacheStore: store,
    packagedRecord: prodBaked,
  });
  assert.equal(d.source, 'packaged');
  const seeded = await store.read('mini-desktop/production/config-last-good.json');
  assert.equal(seeded.configVersion, 'baked-prod-1');
  assert.equal(await store.read('mini-desktop/test/config-last-good.json'), null);
});

test('文件缓存存储在真实临时目录中按环境隔离成两个文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'config-cache-lab-'));
  try {
    const store = createFileCacheStore(root);
    await store.write(cacheRelativePath('mini-desktop', 'production'), prodBaked);
    await store.write(cacheRelativePath('mini-desktop', 'test'), testRecord);
    const prod = await store.read(cacheRelativePath('mini-desktop', 'production'));
    const test = await store.read(cacheRelativePath('mini-desktop', 'test'));
    assert.equal(prod.env, 'production');
    assert.equal(test.env, 'test');
    assert.notEqual(prod.configVersion, test.configVersion);
    // 不存在的键返回 null 而不是抛错
    assert.equal(await store.read('mini-desktop/staging/config-last-good.json'), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('远端拉取：超时归一为 timeout（即使 fetch 不响应 abort）', async () => {
  const d = await fetchRemoteConfig({
    url: 'https://cc.example.com/v1/config',
    timeoutMs: 20,
    fetchImpl: () => new Promise(() => {}),
  });
  assert.equal(d.ok, false);
  assert.equal(d.reason, 'timeout');
});

test('远端拉取：HTTP 错误与坏载荷归一化', async () => {
  const http = await fetchRemoteConfig({
    url: 'https://cc.example.com/cfg',
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  assert.equal(http.reason, 'http_500');

  const bad = await fetchRemoteConfig({
    url: 'https://cc.example.com/cfg',
    fetchImpl: async () => ({ ok: true, json: async () => null }),
  });
  assert.equal(bad.reason, 'bad_payload');

  assert.equal((await fetchRemoteConfig({})).reason, 'url_missing');
});

test('中心 URL 带上客户端支持的 schema 版本用于协商', () => {
  const url = buildCenterUrl('https://cc.example.com/v1/config', {
    appId: 'mini-desktop', env: 'production', supportedSchema: 3,
  });
  assert.match(url, /^https:\/\/cc\.example\.com\/v1\/config\?/);
  assert.match(url, /appId=mini-desktop/);
  assert.match(url, /env=production/);
  assert.match(url, /supportedSchema=3/);
});

test('错误页 HTML 对联系人内容做转义', () => {
  const evilContact = { ...DEFAULT_SUPPORT_CONTACT, team: '<script>alert(1)</script>' };
  const page = buildBlockPage({ reason: 'all_sources_failed', contact: evilContact });
  const html = renderBlockPageHtml(page);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('路线决策：热配置生命周期是硬约束，默认选配置中心+兜底', () => {
  const choice = chooseArchitecture();
  assert.equal(choice.chosen, 'center_fallback');
  assert.deepEqual(choice.candidates, ['center_fallback']);
  assert.equal(IMPLEMENTED_ARCHITECTURE.route, 'center_fallback');
  assert.equal(IMPLEMENTED_ARCHITECTURE.fallbackLayer, 'build_validated_baked_config');
  // 放宽硬约束并把安全门槛提到 9 时，纯打包路线凭安全边界胜出——取舍是真实的
  const bakedChoice = chooseArchitecture({ requireHotConfigLifecycle: false, minSafetyBoundary: 9 });
  assert.equal(bakedChoice.chosen, 'baked_package');
});
