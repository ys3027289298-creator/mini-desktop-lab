
// 插件路径授权（path ACL）：规则 = { plugin, cap, root }
//
// 一条规则就是「某个插件、某种能力（read/write/exec）、一个路径根」的组合；
// 规则按 plugin -> cap 两级分桶，单次校验只命中一个桶，不遍历全部插件的规则。
//
// 针对题目里的三个坑，本模块的处理是结构性的：
//   1. 符号链接：比较的不是字符串，而是 resolve() 之后的真实路径段。
//      默认解析器用 fs.realpath（解析全部软链与 . / ..）；待创建的叶子不存在时
//      回退到「最长存在祖先」再拼回剩余段。前缀匹配按路径段边界做，
//      所以「前缀检查通过、软链指向根外」的链在解析后必然落在根外。
//   2. 大小写：canonicalSegments() 是唯一的归一入口，管线顺序固定
//      （NFC 归一 -> 按目标卷语义决定是否 toLowerCase），规则根与被检路径走同一函数；
//      caseSensitive 显式声明（Windows/macOS/DrvFs 卷传 false）。
//      结论只依赖规则与输入，与规则插入顺序、Map/Set 迭代顺序、大小写写法无关。
//   3. 规则数量：除分桶外，另有「预计算规范化集合索引」引擎 checkSet：
//      构造期把每个根的规范键放进嵌套 Map，校验期沿目标段祖先链做 O(深度) 次
//      精确哈希查找，匹配开销与桶内规则数无关。checkScan 是每次解析后逐规则
//      段比对的参照实现，两者语义等价，测试用差分随机用例锁定。
//
// 目录清单（manifest）模式见 createManifestAcl：插件只需要一组会随升级变化的
// 目录时，授权单位是显式目录清单而不是一个粗前缀或一个钉死的叶子子目录。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const CAPABILITIES = Object.freeze(['read', 'write', 'exec']);
export const CAP_LABEL = Object.freeze({ read: '读', write: '写', exec: '执行' });

const realpathNative = fs.realpathSync.native ?? fs.realpathSync;

// ---------------------------------------------------------------- 归一化

// 唯一的路径规范函数。管线顺序固定，保证「归一化先后顺序变化」不会改变结论：
// 调用方无论传原始大小写还是预先 fold 过的字符串，进入这里后口径一致。
// 返回折叠后的路径段数组；非法输入返回 null。
export function canonicalSegments(p, { caseSensitive = true } = {}) {
  if (typeof p !== 'string' || p.length === 0 || p.includes('\0')) return null;
  const segs = p.replace(/\\/g, '/').split('/').filter((s) => s.length > 0);
  return segs.map((s) => {
    const normalized = s.normalize('NFC');
    // toLowerCase 是与 locale 无关的默认大小写映射；不用 toLocaleLowerCase（随环境翻转）
    return caseSensitive ? normalized : normalized.toLowerCase();
  });
}

export function canonicalKey(segments) {
  return Array.isArray(segments) ? segments.join('/') : '';
}

// 词法硬门：原始路径里出现独立的 .. 段即穿越尝试。
// 真实路径解析是第二道防线，不替代这道旧契约（与 sandbox.mjs 的 bad_path 一致）。
export function hasDotDotSegment(p) {
  return typeof p === 'string' && p.split(/[\\/]+/).some((seg) => seg === '..');
}

// 段边界前缀包含：root 的段序列是 target 段序列的前缀（等长=路径本身命中）。
// /data 的根不会命中 /data2/x —— 字符串 startsWith 做不到这一点。
export function isSegmentPrefix(rootSegs, targetSegs) {
  if (!Array.isArray(rootSegs) || !Array.isArray(targetSegs)) return false;
  if (targetSegs.length < rootSegs.length) return false;
  for (let i = 0; i < rootSegs.length; i++) {
    if (rootSegs[i] !== targetSegs[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------- 路径解析

// 真实路径解析器工厂（默认接 node:fs，测试可注入虚拟解析器）。
// 目标叶子尚不存在（待创建文件）时 realpath 抛 ENOENT：向上找最长的存在祖先
// （祖先链上的软链照样被解析），再接回被剥离的尾段。
export function createFsResolver(deps = {}) {
  const realpath = deps.realpath ?? realpathNative;
  const resolve = deps.resolve ?? path.resolve;
  const dirname = deps.dirname ?? path.dirname;
  const basename = deps.basename ?? path.basename;
  const join = deps.join ?? path.join;
  return function resolveRealPath(p) {
    const abs = resolve(p);
    try {
      return realpath.call(fs, abs);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const tail = [];
    let dir = abs;
    for (;;) {
      const parent = dirname(dir);
      tail.unshift(basename(dir));
      try {
        return join(realpath.call(fs, parent), ...tail);
      } catch (err) {
        if (err.code !== 'ENOENT' || parent === dir) throw err;
        dir = parent;
      }
    }
  };
}

// 生产默认解析器：解析符号链接。
export const resolveRealPath = createFsResolver();

// 词法解析（只折叠 . / ..，不解析软链），供纯逻辑测试注入。
export const lexicalResolver = (p) => path.resolve(p);

// 探测某目录所在卷的大小写语义：建一个仅大小写不同的探针文件，
// 若另一种大小写也能打开，说明卷大小写不敏感（Linux ext4/tmpfs 为敏感；
// Windows NTFS/macOS APFS/WSL DrvFs 为不敏感）。探针用完即删。
let probeSeq = 0;
export function detectCaseSensitivity(dir = os.tmpdir()) {
  const probeDir = fs.mkdtempSync(path.join(dir, 'pathacl-case-'));
  try {
    const token = `${process.pid}-${Date.now().toString(36)}-${(probeSeq++).toString(36)}`;
    const exactName = `CaseProbe${token}`;
    fs.writeFileSync(path.join(probeDir, exactName), 'x');
    const altName = exactName.toLowerCase();
    let altOpens = false;
    try {
      const fd = fs.openSync(path.join(probeDir, altName), 'r');
      fs.closeSync(fd);
      altOpens = true;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return { dir, probeDir, caseSensitive: !altOpens, caseInsensitive: altOpens };
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- 规则归一

export function normalizeRule(input, index = 0) {
  if (!input || typeof input !== 'object') {
    throw new TypeError(`规则[${index}] 必须是对象 { plugin, cap, root }`);
  }
  const plugin = String(input.plugin ?? input.pluginId ?? '');
  if (!plugin) throw new TypeError(`规则[${index}] 缺少 plugin`);
  const cap = String(input.cap ?? '');
  if (!CAPABILITIES.includes(cap)) {
    throw new RangeError(`规则 ${plugin} 的能力 "${cap}" 非法，可选：${CAPABILITIES.join(' / ')}`);
  }
  const root = input.root ?? input.path ?? input.dir;
  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError(`规则 ${plugin}/${cap} 缺少 root 路径`);
  }
  return {
    id: input.id ?? `rule-${index}`,
    plugin,
    cap,
    root,
    kind: input.kind === 'manifest' ? 'manifest' : 'prefix',
  };
}

// 目录清单 → 规则数组：dirs 中每个目录对每个声明能力生成一条规则。
// 清单是数据（可随插件版本增删），不把授权面放大到整个用户目录。
export function manifestRules({ plugin, dirs = [], caps = CAPABILITIES, kind = 'manifest' } = {}) {
  if (!plugin) throw new TypeError('manifestRules 需要 plugin');
  if (!Array.isArray(dirs) || dirs.length === 0) throw new TypeError('manifestRules 需要非空 dirs 清单');
  const badCap = caps.find((c) => !CAPABILITIES.includes(c));
  if (badCap) throw new RangeError(`清单能力 "${badCap}" 非法`);
  const rules = [];
  for (const root of dirs) {
    for (const cap of caps) {
      rules.push({ plugin, cap, root, kind });
    }
  }
  return rules;
}

// 归因选择：多个根命中时取最深（最具体）的；同深按规范键字典序。
// 纯确定性选择，不依赖规则顺序，保证两次校验的归因也一致。
function pickMostSpecific(rules) {
  return rules.slice().sort((a, b) => {
    if (b.rootSegs.length !== a.rootSegs.length) return b.rootSegs.length - a.rootSegs.length;
    if (a.rootKey < b.rootKey) return -1;
    if (a.rootKey > b.rootKey) return 1;
    return 0;
  })[0];
}

// ---------------------------------------------------------------- ACL

/**
 * 创建插件路径授权表。
 *
 * options:
 *   caseSensitive  路径比较是否区分大小写，默认 true（Linux 卷语义）。
 *                  大小写不敏感卷传 false（或 caseInsensitive:true / ignoreCase:true）。
 *   resolve        目标与根的真实路径解析函数，默认 fs 真实路径解析（解析软链）。
 *   resolveRoots   构造时是否立即解析规则根，默认 true；纯词法测试可注入 identity 解析。
 *
 * 返回的 acl.check 默认走基准选出的集合索引引擎（checkSet）；
 * checkScan 是「每次解析再逐规则比对」的参照实现，两者语义必须等价。
 */
export function createPathAcl(rules = [], options = {}) {
  const caseSensitive =
    options.caseSensitive === undefined
      ? options.caseInsensitive === undefined
        ? options.ignoreCase === undefined
          ? true
          : !options.ignoreCase
        : !options.caseInsensitive
      : Boolean(options.caseSensitive);
  const resolve = options.resolve ?? resolveRealPath;
  const resolveRoots = options.resolveRoots ?? true;

  // plugin -> cap -> Rule[]（规则分桶，保留插入顺序仅用于参照遍历）
  const buckets = new Map();
  // plugin -> cap -> Map<rootKey, Rule>（预计算规范化白名单集合索引）
  const rootIndex = new Map();
  const allRules = [];

  function indexRule(rule, index) {
    const normalized = normalizeRule(rule, index);
    const resolvedRoot = resolveRoots ? resolve(normalized.root) : normalized.root;
    const rootSegs = canonicalSegments(resolvedRoot, { caseSensitive });
    if (rootSegs === null) throw new TypeError(`规则 ${normalized.plugin}/${normalized.cap} 的 root 非法`);
    const stored = {
      ...normalized,
      resolvedRoot,
      rootSegs,
      rootKey: rootSegs.length === 0 ? '/' : canonicalKey(rootSegs),
    };
    if (!buckets.has(stored.plugin)) buckets.set(stored.plugin, new Map());
    const byCap = buckets.get(stored.plugin);
    if (!byCap.has(stored.cap)) byCap.set(stored.cap, []);
    byCap.get(stored.cap).push(stored);

    if (!rootIndex.has(stored.plugin)) rootIndex.set(stored.plugin, new Map());
    const capIndex = rootIndex.get(stored.plugin);
    if (!capIndex.has(stored.cap)) capIndex.set(stored.cap, new Map());
    capIndex.get(stored.cap).set(stored.rootKey, stored);

    allRules.push(stored);
    return stored;
  }

  rules.forEach((r, i) => indexRule(r, i));

  function resolveTarget(p) {
    if (typeof p !== 'string' || p.length === 0 || p.includes('\0')) {
      return { error: { ok: false, reason: 'bad_path' } };
    }
    if (hasDotDotSegment(p)) return { error: { ok: false, reason: 'bad_path' } };
    let real;
    try {
      real = resolve(p);
    } catch (err) {
      return { error: { ok: false, reason: 'unresolvable', code: err.code ?? null } };
    }
    const segs = canonicalSegments(real, { caseSensitive });
    if (!segs) return { error: { ok: false, reason: 'bad_path' } };
    return { real, segs, key: canonicalKey(segs) };
  }

  function baseDenied(cap, plugin) {
    if (!CAPABILITIES.includes(cap)) return { ok: false, reason: 'bad_cap', cap };
    const byCap = buckets.get(plugin)?.get(cap);
    if (!byCap || byCap.length === 0) return { ok: false, reason: 'no_rule', plugin, cap };
    return null;
  }

  // 方式一：每次校验解析目标，然后在该插件该能力的桶内逐规则做段边界比对。
  function checkScan({ plugin, cap, path: p } = {}) {
    const denied = baseDenied(cap, plugin);
    if (denied) return denied;
    const target = resolveTarget(p);
    if (target.error) return target.error;
    const bucket = buckets.get(plugin).get(cap);
    const matches = bucket.filter((r) => isSegmentPrefix(r.rootSegs, target.segs));
    if (matches.length === 0) return { ok: false, reason: 'outside_root', realPath: target.real };
    const best = pickMostSpecific(matches);
    return {
      ok: true,
      engine: 'resolve-compare',
      plugin,
      cap,
      ruleId: best.id,
      root: best.resolvedRoot,
      realPath: target.real,
    };
  }

  // 方式二：构造期已把规范化根键放入 Map；校验期沿目标段祖先链逐段精确查找。
  // 每次查找都是哈希精确匹配，总查找次数 ≤ 路径段数，与规则总数无关。
  function checkSet({ plugin, cap, path: p } = {}) {
    const denied = baseDenied(cap, plugin);
    if (denied) return denied;
    const capIndex = rootIndex.get(plugin).get(cap);
    const target = resolveTarget(p);
    if (target.error) return target.error;

    const hits = [];
    const rootRule = capIndex.get('/'); // 根为 '/' 的通配规则
    if (rootRule) hits.push(rootRule);

    let key = '';
    for (const seg of target.segs) {
      key = key ? `${key}/${seg}` : seg;
      const rule = capIndex.get(key);
      if (rule) hits.push(rule);
    }
    if (hits.length === 0) return { ok: false, reason: 'outside_root', realPath: target.real };
    const best = pickMostSpecific(hits);
    return {
      ok: true,
      engine: 'canonical-set',
      plugin,
      cap,
      ruleId: best.id,
      root: best.resolvedRoot,
      realPath: target.real,
    };
  }

  // 稳定指纹：对全部规范根键排序后摘要，只依赖规则集合本身，与顺序无关。
  function fingerprint() {
    const keys = allRules.map((r) => `${r.plugin}\0${r.cap}\0${r.rootKey}`).sort();
    let h = 2166136261; // FNV-1a 32bit，纯字符串、无随机
    const s = keys.join('\n');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `fnv1a-${(h >>> 0).toString(16).padStart(8, '0')}-${keys.length}`;
  }

  return {
    check: checkSet, // 基准按 R_max 尺度的单次耗时排序选出的引擎（见 bench/pathacl.mjs）
    checkScan,
    checkSet,
    addRule(rule) {
      indexRule(rule, allRules.length);
      return true;
    },
    removeRule(id) {
      const idx = allRules.findIndex((r) => r.id === id);
      if (idx === -1) return false;
      const [removed] = allRules.splice(idx, 1);
      buckets.get(removed.plugin)?.get(removed.cap)?.splice(
        buckets.get(removed.plugin).get(removed.cap).indexOf(removed),
        1,
      );
      rootIndex.get(removed.plugin)?.get(removed.cap)?.delete(removed.rootKey);
      return true;
    },
    fingerprint,
    get rules() {
      return [...allRules];
    },
    get stats() {
      return {
        plugins: buckets.size,
        rules: allRules.length,
        capabilityBuckets: [...buckets.values()].reduce((n, m) => n + m.size, 0),
      };
    },
    options: { caseSensitive },
  };
}

// 目录清单授权：插件只需要一组明确目录（典型：自己的 config/data/...），
// 用清单展开成规则并直接使用集合索引引擎。升级新增目录时向 dirs 追加即可，
// 不必放大前缀，也不会因为钉死某个叶子子目录而漏掉新版本文件。
export function createManifestAcl({ plugin, dirs, caps = CAPABILITIES, caseSensitive = true, resolve, resolveRoots } = {}) {
  const rules = manifestRules({ plugin, dirs, caps });
  return createPathAcl(rules, { caseSensitive, resolve, resolveRoots });
}
