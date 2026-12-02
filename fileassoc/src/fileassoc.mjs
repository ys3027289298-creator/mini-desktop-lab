
// 文件关联与协议唤起：命令行解析、单实例转发、路径安全
export function parseArgs(argv) {
  const out = { flags: {}, positional: [], files: [] };
  for (const a of argv ?? []) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      out.flags[k] = v === undefined ? true : v;
    } else if (/^[a-z]+:\/\//i.test(a)) {
      (out.urls ??= []).push(a);
    } else if (a.includes('.') || a.includes('/') || a.includes('\\')) {
      out.files.push(a);
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

// 二次启动时把参数转给已存在的实例
export function createSingleInstance() {
  let primary = null;
  const queued = [];
  return {
    claim(id) {
      if (primary !== null && primary !== id) return { primary: false, forwardTo: primary };
      primary = id;
      return { primary: true };
    },
    forward(argv) { if (primary !== null) queued.push(argv); return queued.length; },
    drain() { const q = queued.splice(0); return q; },
    get owner() { return primary; },
  };
}

// ---- 关联声明、标识解析与诊断 ----
// 系统状态建模为纯数据：associations 是 扩展名 -> { progId }，
// apps 是 progId -> { identifier, path }，fs 是 路径 -> { exists, readable }。
// 下面所有函数都是纯函数：同一份系统状态查两次，结果必然相同。

function lookupProgId(state, progId) {
  return progId ? state?.apps?.[progId] ?? null : null;
}

// 应用标识稳定性：不随版本变化才算标识；会变的标识等于没标识
export function stableIdentifier(identifierByVersion) {
  const ids = Object.values(identifierByVersion ?? {}).filter(Boolean);
  if (!ids.length) return null;
  return ids.every((i) => i === ids[0]) ? ids[0] : null;
}

// 多版本共存：关联指向「最后运行过的版本」，而不是「最后安装的」；
// 都没运行过时退化为最后安装的
export function pickOwnerInstance(instances) {
  const list = (instances ?? []).filter(Boolean);
  if (!list.length) return null;
  const ran = list.filter((i) => i.lastRunAt != null);
  if (ran.length) return ran.reduce((a, b) => (b.lastRunAt > a.lastRunAt ? b : a));
  return list.reduce((a, b) => ((b.installedAt ?? 0) > (a.installedAt ?? 0) ? b : a));
}

// 系统按标识解析当前安装位置：程序移动或绿色版不失效
export function resolveByIdentifier(state, identifier) {
  for (const [progId, app] of Object.entries(state?.apps ?? {})) {
    if (app?.identifier === identifier) return { progId, ...app };
  }
  return null;
}

// 体检：rate = 已正确指向的扩展名数 / 应指向的扩展名数；低于 1 说明还有被抢的
export function auditAssociations(state, { extensions = [], identifier } = {}) {
  const entries = extensions.map((ext) => {
    const cur = state?.associations?.[ext] ?? null;
    const app = cur ? lookupProgId(state, cur.progId) : null;
    const status = !cur ? 'missing' : app?.identifier === identifier ? 'ok' : 'hijacked';
    return { ext, status, progId: cur?.progId ?? null, identifier: app?.identifier ?? null };
  });
  const ok = entries.filter((e) => e.status === 'ok').length;
  return { total: entries.length, ok, rate: entries.length ? ok / entries.length : 1, entries };
}

// 声明策略：首次安装询问用户一次；之后不再问，但保留修复入口
export function planDeclaration({ firstInstall = false, consent = null, audit = null } = {}) {
  if (firstInstall) {
    if (consent === null || consent === undefined) return { action: 'ask' };
    return { action: consent ? 'declare' : 'skip' };
  }
  if (audit && audit.rate < 1) return { action: 'repair' };
  return { action: 'none' };
}

// 修复入口：把被抢/缺失的扩展名重新指到我们，已正确的保持不动
export function repairAssociations(state, { extensions = [], identifier, progId } = {}) {
  const before = auditAssociations(state, { extensions, identifier });
  const ops = before.entries
    .filter((e) => e.status !== 'ok')
    .map((e) => ({ ext: e.ext, from: e.progId, to: progId }));
  return { ops, before: before.rate };
}

// 应用修复结果，返回新状态（不改原状态）
export function applyOps(state, ops) {
  const next = { ...state, associations: { ...(state?.associations ?? {}) } };
  for (const op of ops ?? []) next.associations[op.ext] = { progId: op.to };
  return next;
}

// 关联命令引用应用标识而非绝对路径，由系统解析到当前位置
export function associationCommand(identifier) {
  return identifier ? `app:${identifier}` : null;
}

// 系统解析：标识 -> 当前安装路径；标识不变则程序移动后关联仍有效
export function resolveCommand(state, command) {
  const m = /^app:(.+)$/.exec(command ?? '');
  if (!m) return null;
  return resolveByIdentifier(state, m[1])?.path ?? null;
}

// 诊断：当前指向哪里、文件是否存在、权限够不够
export function diagnoseAssociation(state, ext, { identifier } = {}) {
  const cur = state?.associations?.[ext] ?? null;
  const app = cur ? lookupProgId(state, cur.progId) : null;
  const path = app?.path ?? null;
  const fsEnt = path ? state?.fs?.[path] ?? null : null;
  const exists = fsEnt?.exists === true;
  const readable = fsEnt?.readable === true;
  const ours = app != null && app.identifier === identifier;
  return {
    ext,
    progId: cur?.progId ?? null,
    identifier: app?.identifier ?? null,
    ours,
    path,
    exists,
    readable,
    ok: ours && exists && readable,
  };
}

export function formatDiagnostic(d) {
  return [
    `${d.ext} -> ${d.progId ?? '(未关联)'}`,
    `  标识: ${d.identifier ?? '(无)'}`,
    `  路径: ${d.path ?? '(无)'}`,
    `  文件存在: ${d.exists ? '是' : '否'}`,
    `  可读: ${d.readable ? '是' : '否'}`,
    `  状态: ${d.ok ? '正常' : d.ours ? '目标失效' : '被其他程序占用'}`,
  ].join('\n');
}

// 命令行入口：--diag <ext...> 时返回诊断文本（打印交给调用方），否则返回 null
export function diagnoseCli(argv, state, config = {}) {
  const args = parseArgs(argv);
  if (!args.flags.diag) return null;
  const exts = [...args.positional, ...args.files];
  const want = exts.length ? exts : config.extensions ?? [];
  return want.map((ext) => formatDiagnostic(diagnoseAssociation(state, ext, config))).join('\n');
}

// 两种实现对照：注册表关联（双击即开但会被抢）vs 协议处理器（不受抢但多一步）。
// 各算一次成功率与操作步骤数，按成功率降序、步骤数升序排序，取第一。
export function compareApproaches(approaches) {
  return [...(approaches ?? [])]
    .filter(Boolean)
    .sort((a, b) => b.successRate - a.successRate || a.steps - b.steps);
}

// 由体检结果打分：注册表关联的成功率就是关联完好率，协议处理器不被抢恒为 1
export function scoreApproaches(audit) {
  return compareApproaches([
    { kind: 'registry', successRate: audit?.rate ?? 0, steps: 1 },
    { kind: 'protocol', successRate: 1, steps: 2 },
  ]);
}

// 打开文件前做路径穿越检查
export function safePath(p, root) {
  if (!p || !root) return null;
  const norm = p.replace(/\\/g, '/');
  if (norm.includes('..')) return null;
  const r = root.replace(/\\/g, '/').replace(/\/$/, '');
  const full = norm.startsWith('/') ? norm : `${r}/${norm}`;
  return full.startsWith(r + '/') ? full : null;
}
