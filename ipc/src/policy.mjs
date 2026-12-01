
// 通道安全策略：方法名 + 路径前缀的折中粒度
// 方法名单独管控太粗（一个读文件方法就能读全盘），逐参数枚举太细（规则按调用点膨胀）；
// 折中为「方法名 + 路径前缀」，前缀层数由越权最大影响（前缀下可触达路径数）反推。

function normalizePath(p) {
  if (typeof p !== 'string' || p.length === 0) return null;
  const norm = p.replace(/\\/g, '/');
  // 任何 .. 段都视为穿越尝试，直接拒绝，不做"规范化后再判断"
  const segs = norm.split('/');
  if (segs.includes('..')) return null;
  return norm;
}

// 取前 depth 个非空段组成的前缀，带尾斜杠；depth=0 表示只校验方法名
export function prefixOf(p, depth) {
  const norm = normalizePath(p);
  if (norm === null) return null;
  const segs = norm.split('/').filter((s) => s.length > 0);
  if (depth <= 0) return '/';
  return '/' + segs.slice(0, depth).join('/') + '/';
}

// 规则：{ method, prefix }。同一方法多条规则取并集。
export function createPrefixPolicy(rules = []) {
  const table = new Map();
  for (const r of rules) {
    const prefix = r.prefix === undefined ? '/' : r.prefix;
    if (!table.has(r.method)) table.set(r.method, new Set());
    table.get(r.method).add(prefix);
  }
  return {
    rules: table,
    check(method, path) {
      const prefixes = table.get(method);
      if (!prefixes) return { ok: false, reason: 'method_not_allowed' };
      if (prefixes.has('/')) return { ok: true }; // 方法级放行（不带路径参数的通道）
      const norm = normalizePath(path);
      if (norm === null) return { ok: false, reason: 'bad_path' };
      for (const pre of prefixes) {
        // 前缀匹配：/a/b/ 命中 /a/b/c 与 /a/b/，不命中 /a/b-evil
        if (norm === pre.slice(0, -1) || norm.startsWith(pre)) return { ok: true };
      }
      return { ok: false, reason: 'outside_prefix' };
    },
  };
}

// 构建期注入：把规则序列化成源码，渲染进程加载的是冻结后的产物，运行期无可写表面
// 反例场景（只加载自家页面）应优先用它，省掉运行期校验与"加通道改两处"的维护负担
export function compilePolicy(rules = []) {
  return 'Object.freeze(' + JSON.stringify(rules.map((r) => ({ method: r.method, prefix: r.prefix ?? '/' }))) + ')';
}

export function createCompiledPolicy(compiledSource) {
  // 受控 eval：输入来自构建产物而非网络；产物在构建期已 freeze
  const rules = (0, eval)(compiledSource); // eslint-disable-line no-eval
  return createPrefixPolicy(rules);
}

// 越权最大影响：给定授权根下的一棵代表性目录树，某前缀能触达多少条路径
// tree 形如 { '': ['a'], a: ['b','c'], 'a/b': ['d'] }，键为目录、值为子项名
export function blastRadius(tree, prefix) {
  const root = prefix === '/' ? '' : prefix.replace(/^\/|\/$/g, '');
  if (root !== '' && !Object.prototype.hasOwnProperty.call(tree, root)) return 0;
  let count = 0;
  const walk = (dir) => {
    for (const child of tree[dir] ?? []) {
      count++; // 每个可达子项（文件或目录）都算一个可触达目标
      const childPath = dir === '' ? child : dir + '/' + child;
      if (Object.prototype.hasOwnProperty.call(tree, childPath)) walk(childPath);
    }
  };
  walk(root);
  return count;
}

// 由「可接受的越权最大影响」反推前缀层数：取满足 blastRadius <= limit 的最浅前缀
// 规则维护成本随层数加深而涨（新目录要新规则），所以在安全线内选最浅的
export function choosePrefixDepth(tree, candidatePrefixes, maxBlast) {
  for (const { prefix, depth } of candidatePrefixes.sort((a, b) => a.depth - b.depth)) {
    if (blastRadius(tree, prefix) <= maxBlast) return { depth, prefix, blast: blastRadius(tree, prefix) };
  }
  const deepest = candidatePrefixes.sort((a, b) => b.depth - a.depth)[0];
  return deepest
    ? { depth: deepest.depth, prefix: deepest.prefix, blast: blastRadius(tree, deepest.prefix), feasible: false }
    : { depth: 0, prefix: '/', blast: blastRadius(tree, '/'), feasible: false };
}
