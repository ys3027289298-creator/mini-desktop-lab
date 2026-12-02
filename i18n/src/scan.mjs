// 未翻译字符串扫描器：
// 静态提取源码里的完整字符串字面量，把每个 UI 字符串站点分成四类：
//   table          —— 翻译表里的源语言词条（已走翻译表）
//   keyed-arg      —— t('key') 调用的键（本身不是文案）
//   hardcoded      —— UI 代码里直接写死、既没走 t() 也不在表里的完整文案
//   dynamic        —— 模板插值 / 'a' + x + 'b' 拼出来的字符串，扫描器看不到成品
// 漏检率模型：missRate ≈ dynamicSites / (tableSites + hardcodedSites + dynamicSites)
// （动态拼接站点占全部字符串站点的比例，就是静态扫描的结构性盲区）。

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCAN_EXTENSIONS = new Set(['.mjs', '.js', '.cjs', '.ts', '.mts', '.vue', '.jsx', '.tsx']);
export const DEFAULT_EXCLUDE = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);

// 中文 / 含空格的拉丁散文才算 UI 文案；'ok'、'save' 这类短键、路径、标识符不算
export function isUiText(value) {
  const t = String(value ?? '');
  if (/[一-鿿㐀-䶿]/.test(t)) return true;
  return /[A-Za-z]{2,}/.test(t) && /\s/.test(t);
}

function decodeEscape(ch, source, i) {
  // 返回 [解码后的字符, 跳过的字符数]
  if (ch === 'u' && source[i + 1] === '{') {
    const end = source.indexOf('}', i + 2);
    const hex = source.slice(i + 2, end === -1 ? source.length : end);
    return [String.fromCodePoint(Number.parseInt(hex, 16) || 0xfffd), (end === -1 ? source.length : end + 1) - i];
  }
  if (ch === 'u' || ch === 'x') {
    const len = ch === 'u' ? 4 : 2;
    const hex = source.slice(i + 1, i + 1 + len);
    return [String.fromCodePoint(Number.parseInt(hex, 16) || 0xfffd), len + 1];
  }
  const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0', "'": "'", '"': '"', '`': '`', '\\': '\\' };
  return [map[ch] ?? ch, 1];
}

// 把注释内容替换成等长空白（保留换行与偏移），避免注释里的示例被当成调用/运算符
export function maskComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let quote = null; // 当前所在字符串引号
  while (i < n) {
    const ch = source[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += source[i + 1] ?? ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i += 1; continue; }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') { out += ' '; i += 1; }
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) { out += '*/'; i += 2; }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

// 轻量词法扫描：跳过注释，提取字符串字面量；模板记录插值次数；收集代码态 '+' 位置
export function tokenizeSource(source) {
  const tokens = [];
  const plusPositions = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  while (i < n) {
    const ch = source[i];
    if (ch === '\n') { line += 1; i += 1; continue; }
    // 注释（字符串内部的 // 由字符串消费循环处理，不会走到这里）
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const start = i;
      const startLine = line;
      i += 1;
      let value = '';
      let interpolated = 0;
      let closed = false;
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          const [decoded, skipped] = decodeEscape(source[i + 1] ?? '', source, i + 1);
          value += decoded;
          i += 1 + skipped;
          continue;
        }
        if (quote === '`' && c === '$' && source[i + 1] === '{') {
          interpolated += 1;
          let depth = 1;
          i += 2;
          // 跳过插值表达式（含嵌套花括号）；表达式里的字符串不参与本次提取
          while (i < n && depth > 0) {
            const ec = source[i];
            if (ec === '{') depth += 1;
            else if (ec === '}') depth -= 1;
            if (ec === '\n') line += 1;
            i += 1;
          }
          continue;
        }
        if (c === quote) { i += 1; closed = true; break; }
        if (c === '\n') line += 1;
        value += c;
        i += 1;
      }
      tokens.push({ kind: 'string', quote, value, start, end: i, line: startLine, interpolated, closed });
      continue;
    }
    if (ch === '+') plusPositions.push(i);
    i += 1;
  }
  return { tokens, plusPositions };
}

// 翻译调用点：t('key') / i18n.t("key") / translate('key') / $t(`key`) / tr('key')
const CALL_RE = /\b(?:i18n\s*\.\s*)?(?:translate|\$t|t|tr|tt)\s*\(\s*(['"`])([^'"`\n]+)\1/g;
export function findTranslationCalls(source) {
  const masked = maskComments(source); // 注释里的 t('示例') 不是调用
  const calls = [];
  let m;
  CALL_RE.lastIndex = 0;
  while ((m = CALL_RE.exec(masked)) !== null) {
    const quoteAt = m.index + m[0].indexOf(m[1]);
    calls.push({ key: m[2], line: source.slice(0, m.index).split('\n').length, argStart: quoteAt + 1, argEnd: quoteAt + 1 + m[2].length });
  }
  return calls;
}

// 把被 '+' 连起来的字符串字面量归并成拼接链（并查集），每个含 UI 文案的链 = 1 个动态站点
export function findConcatSites(source, tokens, plusPositions) {
  const strings = tokens.filter((t) => t.kind === 'string' && t.closed);
  const parent = new Map(strings.map((t) => [t.start, t.start]));
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = x;
    while (parent.get(cur) !== cur) { const next = parent.get(cur); parent.set(cur, root); cur = next; }
    return root;
  };
  const union = (a, b) => { parent.set(find(a), find(b)); };
  const hasTerminator = (a, b) => /[;{}]/.test(source.slice(Math.min(a, b), Math.max(a, b)));
  const touched = new Set();
  for (const p of plusPositions) {
    const left = strings.filter((t) => t.end <= p && p - t.end < 80 && !hasTerminator(t.end, p)).pop();
    const right = strings.filter((t) => t.start >= p && t.start - p < 80 && !hasTerminator(p, t.start)).shift();
    if (left) touched.add(left.start);
    if (right) touched.add(right.start);
    if (left && right) union(left.start, right.start);
  }
  const groups = new Map();
  for (const t of strings) {
    if (!touched.has(t.start)) continue;
    const root = find(t.start);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(t);
  }
  const sites = [];
  for (const members of groups.values()) {
    if (!members.some((t) => isUiText(t.value))) continue;
    const sorted = [...members].sort((a, b) => a.start - b.start);
    sites.push({
      kind: 'concat',
      line: sorted[0].line,
      fragments: sorted.map((t) => t.value),
      text: sorted.map((t) => t.value).join('⟨+⟩'),
      starts: sorted.map((t) => t.start),
    });
  }
  return { sites, fragmentStarts: new Set(sites.flatMap((s) => s.starts)) };
}

// 分析翻译表文件里的语言块：'zh-CN': { key: 'value', ... }
// 返回每个词条值的开引号偏移，供主分类把表值标记为 table 而非 hardcoded
export function analyzeTableFile(source) {
  const blocks = [];
  const re = /(['"]?)([A-Za-z]{2}(?:-[A-Za-z0-9]{2,4})?)\1\s*:\s*\{/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const locale = m[2];
    const braceOpen = re.lastIndex - 1;
    let depth = 0;
    let braceClose = -1;
    for (let i = braceOpen; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') { depth -= 1; if (depth === 0) { braceClose = i; break; } }
    }
    if (braceClose === -1) continue;
    const bodyStart = braceOpen + 1;
    const body = source.slice(bodyStart, braceClose);
    const entries = [];
    const pairRe = /^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"])((?:\\.|(?!\2).)*)\2/gm;
    let pm;
    while ((pm = pairRe.exec(body)) !== null) {
      const quoteInMatch = pm[0].indexOf(pm[2]); // 值的开引号在整段匹配中的位置
      entries.push({
        key: pm[1],
        value: pm[3].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c)),
        valueQuoteStart: bodyStart + pm.index + quoteInMatch,
      });
    }
    blocks.push({ locale, count: entries.length, entries, bodyStart, bodyEnd: braceClose });
  }
  return blocks;
}

// 扫描单个源文件，返回分类结果（纯函数，便于单测）
export function scanSourceText(source, { file = '<source>', sourceLocale = 'zh-CN' } = {}) {
  const { tokens, plusPositions } = tokenizeSource(source);
  const rawCalls = findTranslationCalls(source);
  const { sites: concatSites, fragmentStarts } = findConcatSites(source, tokens, plusPositions);
  const tableBlocks = analyzeTableFile(source);

  // 只保留参数位置确实是字符串字面量的调用（排除注释/正则里的形似命中）
  const calls = rawCalls.filter((c) => tokens.some((t) => t.closed && c.argStart >= t.start + 1 && c.argEnd <= t.end - 1));

  // 翻译表词条值的开引号位置 → 这些字面量属于 table 站点
  const tableValueStarts = new Set();
  for (const b of tableBlocks) for (const e of b.entries) tableValueStarts.add(e.valueQuoteStart);

  const hardcoded = [];
  const tableLiterals = [];
  const keyedArgs = [];
  const dynamic = [...concatSites];

  for (const t of tokens) {
    if (t.kind !== 'string' || !t.closed) continue;
    const isCallArg = calls.some((c) => c.argStart >= t.start + 1 && c.argEnd <= t.end - 1);
    if (isCallArg) { keyedArgs.push({ key: t.value, line: t.line }); continue; }
    if (tableValueStarts.has(t.start)) { tableLiterals.push({ line: t.line, text: t.value }); continue; }
    if (t.quote === '`' && t.interpolated > 0) {
      if (isUiText(t.value)) dynamic.push({ kind: 'template', line: t.line, text: t.value, interpolations: t.interpolated });
      continue;
    }
    if (fragmentStarts.has(t.start)) continue; // 拼接片段已计入 concat 站点
    if (!isUiText(t.value)) continue;
    hardcoded.push({ file, line: t.line, text: t.value });
  }

  const sourceBlock = tableBlocks.find((b) => b.locale === sourceLocale) ?? tableBlocks[0];
  const tableValues = new Map();
  for (const b of tableBlocks) for (const e of b.entries) tableValues.set(e.value, e.key);

  for (const h of hardcoded) {
    h.matchesTableValue = tableValues.has(h.text);
    h.tableKey = tableValues.get(h.text) ?? null;
  }

  return {
    file,
    tableBlocks,
    sourceTable: sourceBlock ? { locale: sourceBlock.locale, count: sourceBlock.count, keys: sourceBlock.entries.map((e) => e.key), values: sourceBlock.entries.map((e) => e.value) } : null,
    translationCalls: calls,
    keyedArgs,
    tableLiterals,
    hardcoded,
    dynamic,
    counts: {
      tableSites: sourceBlock?.count ?? 0,
      translatedValues: tableBlocks.filter((b) => b !== sourceBlock).reduce((s, b) => s + b.count, 0),
      hardcoded: hardcoded.length,
      dynamic: dynamic.length,
      translationCalls: calls.length,
    },
  };
}

function walkFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (DEFAULT_EXCLUDE.has(e.name) || e.name.startsWith('.git')) continue;
        walk(join(dir, e.name));
      } else if (e.isFile() && SCAN_EXTENSIONS.has(extname(e.name))) {
        out.push(join(dir, e.name));
      }
    }
  };
  walk(root);
  return out.sort();
}

// 扫描整个工程目录并汇总成报告
export function scanProject(root, options = {}) {
  const { sourceLocale = 'zh-CN', extraExclude = [] } = options;
  const files = walkFiles(root).filter((f) => {
    const rel = relative(root, f).split(sep);
    return !rel.some((part) => extraExclude.includes(part));
  });

  const fileReports = [];
  for (const f of files) {
    const source = readFileSync(f, 'utf8');
    fileReports.push(scanSourceText(source, { file: relative(root, f).split(sep).join('/'), sourceLocale }));
  }

  const tableSites = fileReports.reduce((s, r) => s + r.counts.tableSites, 0);
  const translatedValues = fileReports.reduce((s, r) => s + r.counts.translatedValues, 0);
  const hardcoded = fileReports.flatMap((r) => r.hardcoded);
  const dynamic = fileReports.flatMap((r) => r.dynamic.map((d) => ({ ...d, file: r.file })));
  const callKeys = new Set(fileReports.flatMap((r) => r.translationCalls.map((c) => c.key)));

  // 跨文件建立「表值 → 键」索引：组件里的硬编码可能与翻译表（另一个文件）同文
  const tableValueToKey = new Map();
  const tableKeys = new Set();
  for (const r of fileReports) {
    for (const b of r.tableBlocks) {
      for (const e of b.entries) tableValueToKey.set(e.value, e.key);
    }
    if (r.sourceTable) for (const k of r.sourceTable.keys) tableKeys.add(k);
  }
  for (const h of hardcoded) {
    h.matchesTableValue = tableValueToKey.has(h.text);
    h.tableKey = tableValueToKey.get(h.text) ?? null;
  }

  const unusedKeys = [...tableKeys].filter((k) => !callKeys.has(k)).sort();
  const missingKeys = [...callKeys].filter((k) => !tableKeys.has(k)).sort();

  const staticUiStrings = tableSites + hardcoded.length; // 扫描器能读到完整成品的站点
  const allSites = staticUiStrings + dynamic.length;     // 再加上拼出来的盲区站点
  const hardcodedRatio = staticUiStrings > 0 ? hardcoded.length / staticUiStrings : 0;
  const dynamicShare = allSites > 0 ? dynamic.length / allSites : 0;

  return {
    root,
    sourceLocale,
    filesScanned: files.length,
    fileReports,
    tableSites,
    translatedValues,
    hardcoded,
    hardcodedCount: hardcoded.length,
    dynamic,
    dynamicCount: dynamic.length,
    translationCallCount: fileReports.reduce((s, r) => s + r.counts.translationCalls, 0),
    tableKeys: [...tableKeys].sort(),
    callKeys: [...callKeys].sort(),
    unusedKeys,
    missingKeys,
    duplicateHardcoded: hardcoded.filter((h) => h.matchesTableValue),
    // 任务口径的两个式子
    formulas: {
      untranslatedRatio: 'hardcodedStrings / totalStrings',
      hardcodedRatio,
      missRate: 'dynamicConcatSites / (tableSites + hardcodedSites + dynamicConcatSites)',
      missRateEstimate: dynamicShare,
      dynamicShare,
    },
  };
}

// 给人看的扫描摘要（bench 输出 / CLI 用）
export function renderScanReport(report) {
  const lines = [];
  lines.push(`扫描 ${report.filesScanned} 个源文件（源语言 ${report.sourceLocale}）`);
  lines.push(`翻译表词条 table=${report.tableSites}，其他语言译文值=${report.translatedValues}，翻译调用=${report.translationCallCount}`);
  lines.push(`硬编码文案 hardcoded=${report.hardcodedCount}，动态拼接站点 dynamic=${report.dynamicCount}`);
  lines.push(`未翻译比例（硬编码/总字符串）= ${report.hardcodedCount}/${report.tableSites + report.hardcodedCount} = ${(report.formulas.hardcodedRatio * 100).toFixed(1)}%`);
  lines.push(`动态拼接占比 → 扫描漏检率估计 = ${(report.formulas.missRateEstimate * 100).toFixed(1)}%`);
  for (const h of report.hardcoded) {
    lines.push(`  [硬编码] ${h.file}:${h.line} ${JSON.stringify(h.text)}${h.matchesTableValue ? `  (表里已有 key=${h.tableKey})` : ''}`);
  }
  for (const d of report.dynamic) {
    lines.push(`  [动态${d.kind === 'template' ? '模板' : '拼接'}] ${d.file}:${d.line} ${JSON.stringify(d.text)}`);
  }
  if (report.missingKeys.length) lines.push(`调用了但表里缺失的键: ${report.missingKeys.join(', ')}`);
  if (report.unusedKeys.length) lines.push(`表里定义但暂无调用的键: ${report.unusedKeys.length} 个`);
  return lines.join('\n');
}

// 便于脚本直接运行：node i18n/src/scan.mjs [目录]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2] ?? '.';
  const report = scanProject(target);
  console.log(renderScanReport(report));
}
