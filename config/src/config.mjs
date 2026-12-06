// 配置启动链（事故修复版）
//
// 事故根因：启动时按「远端配置中心 → 本地缓存 → 代码默认值」取配置，
// 而代码默认值是开发时填的、指向测试环境；全新安装（无缓存）+ 配置中心不可达时，
// 正式版客户端把几十个用户的数据写进了测试库，追回花了三天。
//
// 本模块的治理原则：
// 1. 默认值不指向任何真实环境——SAFE_DEFAULTS 没有任何端点，它不是可用配置，
//    只是「所有真实来源都失败」时的阻断探针。
// 2. 三个能承载环境配置的来源依次尝试：远端中心 → 隔离缓存 → 打包兜底；
//    全部失败（或记录与构建环境不一致 / schema 过新）必须阻断启动，
//    并给出明确错误页和联系人，而不是带着猜测连库。
// 3. 环境判定是纯函数：同一份启动快照重放任意次，结论完全一致。

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// ---------------------------------------------------------------------------
// 环境标识与应用标识
// ---------------------------------------------------------------------------

//  canonical 环境名是唯一的判定依据；别名只做确定性归一化，不做模糊猜测。
export const ENVIRONMENTS = Object.freeze({
  development: { id: 'development', aliases: ['dev', 'local', 'development'] },
  test: { id: 'test', aliases: ['test', 'testing', 'qa', 'ci'] },
  staging: { id: 'staging', aliases: ['staging', 'stage', 'pre', 'preprod'] },
  production: { id: 'production', aliases: ['production', 'prod', 'release', 'live'] },
});

const ENV_ALIAS = new Map();
for (const env of Object.values(ENVIRONMENTS)) {
  for (const alias of env.aliases) ENV_ALIAS.set(alias.toLowerCase(), env.id);
}

export function normalizeEnvName(env) {
  if (typeof env !== 'string') return null;
  const key = env.trim().toLowerCase();
  return ENV_ALIAS.get(key) ?? null;
}

// 应用标识只允许小写字母数字与 .-_，杜绝路径段注入。
export function normalizeAppId(appId) {
  if (typeof appId !== 'string') return null;
  const id = appId.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.-]{0,63}$/.test(id) ? id : null;
}

// 启动身份 = 应用标识 + 构建环境名。缓存隔离、打包校验、协商都以它为准。
export function resolveIdentity({ appId, env } = {}) {
  const normalizedAppId = normalizeAppId(appId);
  const normalizedEnv = normalizeEnvName(env);
  const errors = [];
  if (!normalizedAppId) errors.push('invalid_app_id');
  if (!normalizedEnv) errors.push(`unknown_env:${String(env)}`);
  return {
    ok: errors.length === 0,
    appId: normalizedAppId,
    env: normalizedEnv,
    errors,
  };
}

// ---------------------------------------------------------------------------
// 联系人与阻断错误页
// ---------------------------------------------------------------------------

// .example 是 RFC 2606 保留域，这里的联系方式是占位契约；
// 真实发布时由运维在打包清单里覆盖（见 buildBlockPage 的 contact 注入）。
export const DEFAULT_SUPPORT_CONTACT = Object.freeze({
  team: '桌面客户端平台组',
  email: 'desktop-platform@support.example.com',
  url: 'https://support.example.com/desktop',
  hours: '工作日 10:00–19:00',
});

export const BLOCK_REASON = Object.freeze({
  allSourcesFailed: 'all_sources_failed',
  badBuildIdentity: 'bad_build_identity',
});

// 结构化错误页契约：UI（Electron 窗口 / WebView）把它渲染成「配置加载失败」页。
// 不包含任何时钟/随机量，保证重放结果一致。
export function buildBlockPage({ reason, identity = null, tried = [], contact = DEFAULT_SUPPORT_CONTACT } = {}) {
  const code = `CONFIG_START_BLOCKED_${String(reason).toUpperCase()}`;
  return Object.freeze({
    kind: 'config-block',
    code,
    title: '配置加载失败，客户端已阻止启动',
    message:
      '配置中心、本地缓存和安装包兜底配置均不可用，或配置的环境与本客户端构建环境不一致。' +
      '为避免把数据写入错误环境，客户端不会继续启动。请按下方联系方式联系支持。',
    reason,
    identity: identity ? Object.freeze({ appId: identity.appId ?? null, env: identity.env ?? null }) : null,
    tried: tried.map((t) =>
      Object.freeze({
        source: t.source,
        status: t.status,
        reason: t.reason ?? null,
      }),
    ),
    contact: Object.freeze({ ...contact }),
    actions: Object.freeze([
      Object.freeze({ id: 'retry', label: '重试启动' }),
      Object.freeze({ id: 'open-log', label: '打开日志目录' }),
      Object.freeze({
        id: 'contact-support',
        label: `联系${contact.team}`,
        target: contact.email,
        url: contact.url ?? null,
      }),
    ]),
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

// 错误页的最小 HTML 渲染，供不依赖框架的启动壳直接加载；内容全部转义。
export function renderBlockPageHtml(page) {
  const rows = page.tried
    .map(
      (t) =>
        `<tr><td>${escapeHtml(t.source)}</td><td>${escapeHtml(t.status)}</td>` +
        `<td>${escapeHtml(t.reason ?? '')}</td></tr>`,
    )
    .join('\n');
  const identity = page.identity
    ? `${escapeHtml(page.identity.appId ?? '?')} / ${escapeHtml(page.identity.env ?? '?')}`
    : '未知';
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${escapeHtml(page.title)}</title>
<style>
  body{font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;background:#f5f6f8;color:#1f2329}
  .card{max-width:640px;margin:64px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 4px 24px rgba(0,0,0,.08)}
  h1{font-size:20px;margin:0 0 12px} .code{font-family:ui-monospace,monospace;font-size:12px;color:#8a919f}
  p{line-height:1.7;color:#4e5563} table{border-collapse:collapse;width:100%;margin:16px 0;font-size:13px}
  td,th{border:1px solid #e5e7eb;padding:6px 10px;text-align:left}
  .contact{background:#f0f4ff;border-radius:8px;padding:14px 16px;line-height:1.8}
  .actions{margin-top:20px} .btn{display:inline-block;margin-right:12px;padding:8px 18px;border-radius:8px;background:#2b5cff;color:#fff;text-decoration:none}
  .btn.secondary{background:#eef0f4;color:#1f2329}
</style></head>
<body><main class="card">
  <h1>${escapeHtml(page.title)}</h1>
  <div class="code">${escapeHtml(page.code)} · 身份 ${identity}</div>
  <p>${escapeHtml(page.message)}</p>
  <table><thead><tr><th>来源</th><th>状态</th><th>原因</th></tr></thead><tbody>${rows}
  </tbody></table>
  <div class="contact">请联系 <strong>${escapeHtml(page.contact.team)}</strong><br>
    邮箱：<a href="mailto:${escapeHtml(page.contact.email)}">${escapeHtml(page.contact.email)}</a><br>
    ${page.contact.url ? `工单/支持页：<a href="${escapeHtml(page.contact.url)}">${escapeHtml(page.contact.url)}</a><br>` : ''}
    服务时间：${escapeHtml(page.contact.hours ?? '')}
  </div>
  <div class="actions">
    <a class="btn" href="app://config-retry">重试</a>
    <a class="btn secondary" href="app://open-log">打开日志目录</a>
  </div>
</main></body></html>`;
}

// ---------------------------------------------------------------------------
// 安全默认值：不指向任何真实环境
// ---------------------------------------------------------------------------

// 事故里的代码默认值长这样（开发填写，指向测试库）——现在它被禁用为可用来源：
// 没有 env、没有任何端点，校验永远不通过，只能走到阻断页。
export const SAFE_DEFAULTS = Object.freeze({
  appId: null,
  env: null,
  configVersion: 'safe-default-no-environment',
  schemaVersion: 0,
  endpoints: Object.freeze({ configCenter: null, api: null, database: null }),
  features: Object.freeze({}),
  safeDefault: true,
});

const ENDPOINT_KEYS = ['configCenter', 'api', 'database'];

// 扫描一份配置/默认值里所有非空端点目标，供回归测试与启动自检使用。
export function scanEndpointTargets(record) {
  const endpoints = record?.endpoints ?? {};
  return ENDPOINT_KEYS.filter((k) => typeof endpoints[k] === 'string' && endpoints[k].trim() !== '').map((k) => ({
    key: k,
    target: endpoints[k],
  }));
}

// 安全默认值必须环境无关：env 为空且没有任何端点。
export function validateSafeDefaults(defaults = SAFE_DEFAULTS) {
  const violations = [];
  if (defaults?.env != null) violations.push(`defaults_env_must_be_null:${defaults.env}`);
  for (const { key, target } of scanEndpointTargets(defaults)) {
    violations.push(`defaults_endpoint_must_be_empty:${key}=${target}`);
  }
  return { ok: violations.length === 0, violations };
}

// ---------------------------------------------------------------------------
// 配置记录校验
// ---------------------------------------------------------------------------

const CONFIG_FIELDS = new Set([
  'appId', 'env', 'configVersion', 'schemaVersion', 'endpoints', 'features',
  'contact', 'minClientVersion', 'withdrawn', 'seq', 'publishedAt',
]);

export function isValidEndpointValue(v) {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s || /\s/.test(s)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return Boolean(u.hostname);
    } catch {
      return false;
    }
  }
  // host 或 host:port（允许内部域名）
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/i.test(s);
}

// 校验一条配置记录能否被当前启动身份使用。
// expectedEnv/expectedAppId：构建身份；supportedSchema：客户端能理解的最高 schema 版本。
export function validateConfigRecord(record, { expectedEnv = null, expectedAppId = null, supportedSchema = null } = {}) {
  const errors = [];
  const warnings = [];
  if (!record || typeof record !== 'object') return { ok: false, errors: ['record_not_object'], warnings, unknownFields: [] };

  const env = normalizeEnvName(record.env);
  if (record.env === undefined || record.env === null || record.env === '') {
    errors.push('env_missing');
  } else if (!env) {
    errors.push(`env_unknown:${String(record.env)}`);
  } else if (expectedEnv && env !== expectedEnv) {
    // 双保险：即使缓存目录隔离失效，记录自带的环境标记不一致也绝不放行。
    errors.push(`env_mismatch:record=${env} expected=${expectedEnv}`);
  }

  if (record.appId !== undefined && record.appId !== null) {
    const app = normalizeAppId(record.appId);
    if (!app) errors.push(`app_id_invalid:${String(record.appId)}`);
    else if (expectedAppId && app !== expectedAppId) errors.push(`app_id_mismatch:record=${app} expected=${expectedAppId}`);
  }

  if (!record.configVersion || typeof record.configVersion !== 'string') errors.push('config_version_missing');
  if (!Number.isInteger(record.schemaVersion) || record.schemaVersion < 0) {
    errors.push('schema_version_invalid');
  } else if (supportedSchema !== null && record.schemaVersion > supportedSchema) {
    // 老客户端读到新 schema 配置会在解析新字段时崩；协商层本应避免，这里是客户端侧硬闸。
    errors.push(`schema_too_new:record=${record.schemaVersion} client=${supportedSchema}`);
  }

  const endpoints = record.endpoints ?? {};
  let endpointCount = 0;
  if (typeof endpoints !== 'object' || Array.isArray(endpoints)) {
    errors.push('endpoints_not_object');
  } else {
    for (const [key, value] of Object.entries(endpoints)) {
      if (value === null || value === undefined || value === '') continue;
      if (!isValidEndpointValue(value)) {
        errors.push(`endpoint_invalid:${key}`);
        continue;
      }
      endpointCount += 1;
    }
    if (endpointCount === 0) errors.push('no_usable_endpoint');
  }

  const unknownFields = Object.keys(record).filter((k) => !CONFIG_FIELDS.has(k));
  if (unknownFields.length > 0) {
    // 前向兼容：不认识的字段只告警、不崩溃（配合版本协商从源头避免下发）。
    warnings.push(`unknown_fields:${unknownFields.join(',')}`);
  }

  return { ok: errors.length === 0, errors, warnings, env, unknownFields };
}

// 宽容规范化：只保留当前版本认识的字段，未知字段剥离而不是抛错。
export function normalizeConfigRecord(record) {
  const out = {};
  for (const key of CONFIG_FIELDS) {
    if (key in record) out[key] = record[key];
  }
  return out;
}

// ---------------------------------------------------------------------------
// 打包流程门禁：兜底配置由运维在打包时写入，环境标识必须与构建环境一致
// ---------------------------------------------------------------------------

// 纯校验：返回结构化结果，打包脚本与 CI 调用它，不一致就失败。
export function validateBakedConfig(baked, build) {
  const errors = [];
  const identity = resolveIdentity(build);
  if (!identity.ok) errors.push(...identity.errors.map((e) => `build_${e}`));

  if (!baked || typeof baked !== 'object') {
    return { ok: false, errors: ['baked_config_missing'], identity, bakedEnv: null };
  }

  // 核心校验（事故最要命的一处的直接闸门）：包内配置的环境标识 == 构建环境。
  const bakedEnv = normalizeEnvName(baked.env);
  if (baked.env === undefined || baked.env === null || baked.env === '') {
    errors.push('baked_env_missing');
  } else if (!bakedEnv) {
    errors.push(`baked_env_unknown:${String(baked.env)}`);
  } else if (identity.ok && bakedEnv !== identity.env) {
    errors.push(`env_mismatch:baked=${bakedEnv} build=${identity.env}`);
  }

  if (baked.appId !== undefined && baked.appId !== null) {
    const bakedApp = normalizeAppId(baked.appId);
    if (!bakedApp) errors.push(`baked_app_id_invalid:${String(baked.appId)}`);
    else if (identity.appId && bakedApp !== identity.appId) {
      errors.push(`app_id_mismatch:baked=${bakedApp} build=${identity.appId}`);
    }
  }

  if (!baked.configVersion || typeof baked.configVersion !== 'string') errors.push('baked_config_version_missing');
  if (!Number.isInteger(baked.schemaVersion) || baked.schemaVersion < 1) errors.push('baked_schema_version_invalid');

  const endpoints = baked.endpoints ?? {};
  if (typeof endpoints !== 'object' || Array.isArray(endpoints)) {
    errors.push('baked_endpoints_not_object');
  } else {
    let count = 0;
    for (const key of ENDPOINT_KEYS) {
      const v = endpoints[key];
      if (v === null || v === undefined || v === '') continue;
      if (!isValidEndpointValue(v)) errors.push(`baked_endpoint_invalid:${key}`);
      else count += 1;
    }
    if (count === 0) errors.push('baked_has_no_usable_endpoint');
  }

  return { ok: errors.length === 0, errors, identity, bakedEnv };
}

// 打包流程直接调用：不通过就抛错，流水线非零退出，包打不出来。
export function assertPackagedConfig(baked, build) {
  const result = validateBakedConfig(baked, build);
  if (!result.ok) {
    const err = new Error(`打包配置校验失败，禁止出包：${result.errors.join('；')}`);
    err.code = 'PACKAGED_CONFIG_INVALID';
    err.errors = result.errors;
    throw err;
  }
  return result;
}

// ---------------------------------------------------------------------------
// 缓存隔离：应用标识 + 环境名共同定出缓存作用域
// ---------------------------------------------------------------------------

// 逻辑相对路径：<appId>/<env>/config-last-good.json
// 同一台机器上正式版(production)与测试版(test)路径不同，互不读写。
export function cacheRelativePath(appId, env) {
  const identity = resolveIdentity({ appId, env });
  if (!identity.ok) {
    const err = new Error(`缓存作用域身份非法：${identity.errors.join(',')}`);
    err.code = 'BAD_CACHE_IDENTITY';
    throw err;
  }
  return `${identity.appId}/${identity.env}/config-last-good.json`;
}

// 作用域键（内存存储 / 日志 / 指标用）。
export function cacheScopeKey(appId, env) {
  return cacheRelativePath(appId, env).replace('/config-last-good.json', '');
}

// 内存缓存存储（测试与无盘场景）。读写都返回深拷贝，避免调用方污染内部状态。
export function createMemoryCacheStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  return {
    kind: 'memory',
    async read(key) {
      return map.has(key) ? clone(map.get(key)) : null;
    },
    async write(key, record) {
      map.set(key, clone(record));
    },
    async remove(key) {
      map.delete(key);
    },
    keys() {
      return [...map.keys()];
    },
  };
}

// 文件缓存存储：key 必须来自 cacheRelativePath（已做白名单字符清洗）。
export function createFileCacheStore(root) {
  return {
    kind: 'file',
    root,
    async read(key) {
      const file = join(root, key);
      try {
        const raw = await readFile(file, 'utf8');
        return JSON.parse(raw);
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
      }
    },
    async write(key, record) {
      const file = join(root, key);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      return file;
    },
  };
}

// ---------------------------------------------------------------------------
// 远端配置中心访问（超时可控；fetch 可注入，测试不依赖网络）
// ---------------------------------------------------------------------------

export function buildCenterUrl(baseUrl, { appId, env, supportedSchema } = {}) {
  const url = new URL(baseUrl);
  url.searchParams.set('appId', String(appId));
  url.searchParams.set('env', String(env));
  url.searchParams.set('supportedSchema', String(supportedSchema));
  return url.toString();
}

// 拉取一份远端记录。超时/HTTP 错误/坏载荷都归一为 { ok:false, reason }，
// 由解析链决定是否降级，而不是让启动崩溃。
export async function fetchRemoteConfig({ url, timeoutMs = 3000, fetchImpl, headers = {} } = {}) {
  const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (!fetcher) return { ok: false, reason: 'fetch_unavailable' };
  if (!url) return { ok: false, reason: 'url_missing' };

  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { controller.abort(); } catch { /* 已结束 */ }
      const e = new Error(`config center timeout after ${timeoutMs}ms`);
      e.name = 'ConfigTimeout';
      reject(e);
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([
      fetcher(url, { signal: controller.signal, headers: { accept: 'application/json', ...headers } }),
      timeout,
    ]);
    if (!response || !response.ok) return { ok: false, reason: `http_${response?.status ?? 'unknown'}` };
    const data = await response.json();
    const record = data && typeof data === 'object' && data.record ? data.record : data;
    if (!record || typeof record !== 'object') return { ok: false, reason: 'bad_payload' };
    return { ok: true, record };
  } catch (err) {
    if (err?.name === 'ConfigTimeout' || err?.name === 'AbortError') return { ok: false, reason: 'timeout' };
    return { ok: false, reason: 'network_error', message: String(err?.message ?? err) };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 核心：三来源（+安全默认探针）依次尝试的纯解析
// ---------------------------------------------------------------------------

export const SOURCE_ORDER = Object.freeze(['remote', 'cache', 'packaged', 'defaults']);

// 输入是一次启动的完整快照（所有 IO 都在外面完成），输出是确定性判定。
//
// input:
//   appId, env            本构建的身份（决定环境判定）
//   supportedSchema       本客户端能理解的最高配置 schema 版本
//   remote                null（无远端尝试）| { ok:true, record } | { ok:false, reason }
//   cache                 null | { record }                     隔离缓存中的上一份
//   packaged              null | { record }                     打包写入的兜底配置
//   defaults              代码安全默认值（默认 SAFE_DEFAULTS）
//   contact               错误页联系人覆盖
export function resolveConfig(input = {}) {
  const {
    appId,
    env,
    supportedSchema = 0,
    remote = null,
    cache = null,
    packaged = null,
    defaults = SAFE_DEFAULTS,
    contact = DEFAULT_SUPPORT_CONTACT,
  } = input;

  const identity = resolveIdentity({ appId, env });
  const tried = [];

  const slots = [
    { source: 'remote', slot: remote },
    { source: 'cache', slot: cache },
    { source: 'packaged', slot: packaged },
    { source: 'defaults', slot: { record: defaults } },
  ];

  for (const { source, slot } of slots) {
    if (slot == null) {
      tried.push({ source, status: 'skipped', reason: 'source_absent' });
      continue;
    }
    if (source === 'remote' && slot.ok === false) {
      tried.push({ source, status: 'unavailable', reason: slot.reason ?? 'remote_error' });
      continue;
    }
    const record = slot.record ?? null;
    if (!record || typeof record !== 'object') {
      tried.push({ source, status: 'rejected', reason: 'empty_record' });
      continue;
    }

    const result = validateConfigRecord(record, {
      expectedEnv: identity.ok ? identity.env : null,
      expectedAppId: identity.ok ? identity.appId : null,
      supportedSchema,
    });

    if (!result.ok) {
      tried.push({ source, status: 'rejected', reason: result.errors.join(';'), errors: result.errors, warnings: result.warnings });
      continue;
    }

    // 命中第一个「环境一致、schema 可理解、端点可用」的来源。
    return {
      ok: true,
      decision: 'start',
      source,
      identity: identity.ok ? { appId: identity.appId, env: identity.env } : identity,
      env: result.env,
      configVersion: record.configVersion,
      schemaVersion: record.schemaVersion,
      warnings: result.warnings,
      unknownFields: result.unknownFields,
      config: record,
      tried,
      shouldPersistCache: source === 'remote' || source === 'packaged',
    };
  }

  // 所有真实来源都失败；安全默认值本身永远过不了校验 → 阻断。
  const reason = identity.ok ? BLOCK_REASON.allSourcesFailed : BLOCK_REASON.badBuildIdentity;
  const errorPage = buildBlockPage({ reason, identity: identity.ok ? identity : null, tried, contact });
  return {
    ok: false,
    decision: 'block',
    reason,
    identity,
    tried,
    errorPage,
  };
}

// 语义别名：启动路径上的入口名。
export const resolveStartup = resolveConfig;

// ---------------------------------------------------------------------------
// 带 IO 的启动装配：取各来源快照 → 纯判定 → 回写隔离缓存
// ---------------------------------------------------------------------------

export async function loadStartupConfig(deps = {}) {
  const {
    appId,
    env,
    supportedSchema = 0,
    fetchRemote: fetchRemoteSource = null, // async () => remote slot
    cacheStore = null,                       // { read(key), write(key, record) }
    packagedRecord = null,                   // 从安装包内读到的兜底配置对象
    contact = DEFAULT_SUPPORT_CONTACT,
  } = deps;

  const identity = resolveIdentity({ appId, env });
  const cacheKey = identity.ok ? cacheRelativePath(appId, env) : null;

  // 1) 远端（超时由 fetchRemoteConfig 或注入适配器归一化）
  let remoteSlot = null;
  if (typeof fetchRemoteSource === 'function' && identity.ok) {
    try {
      remoteSlot = await fetchRemoteSource({ appId, env, supportedSchema });
    } catch (err) {
      remoteSlot = { ok: false, reason: `remote_exception:${String(err?.message ?? err)}` };
    }
  }

  // 2) 隔离缓存；损坏/读失败按未命中处理，绝不带着坏缓存启动
  let cacheSlot = null;
  if (cacheStore && cacheKey) {
    try {
      const cached = await cacheStore.read(cacheKey);
      if (cached && typeof cached === 'object') cacheSlot = { record: cached };
    } catch {
      cacheSlot = null;
    }
  }

  // 3) 打包兜底
  const packagedSlot = packagedRecord && typeof packagedRecord === 'object' ? { record: packagedRecord } : null;

  // 4) 纯判定（可重放）
  const decision = resolveConfig({
    appId,
    env,
    supportedSchema,
    remote: remoteSlot,
    cache: cacheSlot,
    packaged: packagedSlot,
    contact,
  });

  // 命中后维护缓存：远端新配置落 last-good；打包兜底命中时补种缓存，
  // 使下次中心不可达时缓存就是与构建环境一致的配置。缓存写失败不阻断启动。
  if (decision.ok && cacheStore && cacheKey && decision.shouldPersistCache) {
    try {
      await cacheStore.write(cacheKey, decision.config);
    } catch {
      /* 缓存写入失败只影响下次离线，不影响本次启动 */
    }
  }

  return decision;
}

// ---------------------------------------------------------------------------
// 路线决策：配置中心+兜底 vs 配置打进包，按「灵活性代价 / 安全边界」打分选择
// ---------------------------------------------------------------------------

export const ARCHITECTURE_ROUTES = Object.freeze([
  {
    id: 'center_fallback',
    label: '配置中心 + 本地兜底',
    // 灵活性收益（1-10）：配置分钟级生效，可按环境/版本下发，可独立回滚。
    flexibility: 9,
    // 为灵活性付出的代价（复杂度/运维面，1-10，越高越贵）。
    flexibilityCost: 6,
    costDrivers: [
      '四来源优先级与降级语义',
      '中心超时与缓存陈旧处理',
      '客户端/配置版本协商与多版本留存',
      'appId+env 缓存目录隔离',
      '配置历史、审计与一键回滚',
    ],
    // 落地全部控制后的安全边界（1-10）：fail-closed 阻断 + 构建门禁 +
    // 路径/标记双隔离 + 协商防新字段 + 历史回滚。
    safetyBoundary: 8,
    hotConfigChange: true,
    hotRollback: true,
  },
  {
    id: 'baked_package',
    label: '配置打进安装包',
    flexibility: 3,
    flexibilityCost: 2,
    costDrivers: ['单一来源、无协商与同步面'],
    // 信任链最短；但本次事故的肇事默认值本身就是包内配置，
    // 没有构建期环境校验时安全边界并不成立，加门禁后可达 9。
    safetyBoundary: 9,
    hotConfigChange: false,
    hotRollback: false,
  },
]);

// 硬约束：配置变更与回滚是独立于客户端发版的两条线（题面明确要求配置可单独回滚），
// 因此不支持热配置生命周期的路线直接出局；再在满足安全边界下限的路线里取灵活性最高者。
export function chooseArchitecture({ requireHotConfigLifecycle = true, minSafetyBoundary = 8 } = {}) {
  const eligible = ARCHITECTURE_ROUTES.filter(
    (r) =>
      (!requireHotConfigLifecycle || (r.hotConfigChange && r.hotRollback)) &&
      r.safetyBoundary >= minSafetyBoundary,
  );
  if (eligible.length === 0) return { chosen: null, reason: 'no_route_meets_constraints', candidates: [] };
  const chosen = eligible.reduce((a, b) => (b.flexibility > a.flexibility ? b : a));
  return { chosen: chosen.id, route: chosen, candidates: eligible.map((r) => r.id) };
}

// 实际落地形态：以路线一为主，把路线二的「构建期校验的包内配置」作为最后一层兜底。
export const IMPLEMENTED_ARCHITECTURE = Object.freeze({
  route: 'center_fallback',
  fallbackLayer: 'build_validated_baked_config',
  effectiveFlexibility: 9,
  effectiveFlexibilityCost: 7,
  effectiveSafetyBoundary: 9,
  rationale:
    '纯打包路线无法满足配置独立变更与一键回滚（改配置必须发版）；' +
    '纯中心路线在超时/冷启动时体验差且默认值曾指向测试库。' +
    '故选「配置中心 + 隔离缓存 + 构建门禁打包兜底 + 全失败阻断」的混合链。',
});
