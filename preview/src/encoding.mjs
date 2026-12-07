// preview/src/encoding.mjs
//
// 第二轮优化：字符编码探测分段化。
// 旧探测要扫整个文件才能定编码，是按需解压之后火焰图上的第二块厚平顶。
// 现在只取开头一小段来判：
//   1. BOM 精确判定（UTF-8 / UTF-16LE / UTF-16BE）；
//   2. 严格 UTF-8 校验（样本尾部可能切断多字节字符，先回退最多 3 字节）；
//   3. 老中文编码（GB18030/GBK/Big5）的严格解码 + 可读性启发式；
//   4. 都判不出来时，按扩展名给默认编码——现代日志/文本产物基本与扩展名一致，
//      所以这个默认值在多数情况下是对的。

export const ENCODING_SAMPLE_BYTES = 4096;

// 扩展名 -> 默认编码。只放文本类扩展名；未列出的扩展名走 FALLBACK_ENCODING。
export const DEFAULT_ENCODING_BY_EXT = Object.freeze({
  txt: 'utf-8',
  text: 'utf-8',
  log: 'utf-8',
  md: 'utf-8',
  markdown: 'utf-8',
  json: 'utf-8',
  jsonl: 'utf-8',
  ndjson: 'utf-8',
  csv: 'utf-8',
  tsv: 'utf-8',
  yaml: 'utf-8',
  yml: 'utf-8',
  xml: 'utf-8',
  html: 'utf-8',
  htm: 'utf-8',
  xhtml: 'utf-8',
  js: 'utf-8',
  mjs: 'utf-8',
  cjs: 'utf-8',
  ts: 'utf-8',
  tsx: 'utf-8',
  jsx: 'utf-8',
  css: 'utf-8',
  scss: 'utf-8',
  less: 'utf-8',
  ini: 'utf-8',
  conf: 'utf-8',
  config: 'utf-8',
  cfg: 'utf-8',
  properties: 'utf-8',
  env: 'utf-8',
  sh: 'utf-8',
  bash: 'utf-8',
  py: 'utf-8',
  java: 'utf-8',
  c: 'utf-8',
  h: 'utf-8',
  cpp: 'utf-8',
  hpp: 'utf-8',
  cc: 'utf-8',
  go: 'utf-8',
  rs: 'utf-8',
  rb: 'utf-8',
  php: 'utf-8',
  sql: 'utf-8',
});

export const FALLBACK_ENCODING = 'utf-8';

export function extensionOf(name) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  const dot = base.lastIndexOf('.');
  // dot === 0 覆盖 ".gitignore"：这不是扩展名。
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

function tryDecodeStrict(label, buf) {
  try {
    return new TextDecoder(label, { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

// 样本切点可能落在多字节字符中间：从尾部逐字节回退，找到最长的严格合法前缀。
function strictPrefix(label, buf, maxTailTrim = 3) {
  const limit = Math.min(maxTailTrim, buf.length);
  for (let trim = 0; trim <= limit; trim += 1) {
    const slice = trim === 0 ? buf : buf.subarray(0, buf.length - trim);
    const text = tryDecodeStrict(label, slice);
    if (text !== null) return { text, trimmedTail: trim };
  }
  return null;
}

function isReasonableText(text) {
  let cjk = 0;
  let reasonable = 0;
  let total = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    total += 1;
    const isCjk = cp >= 0x4e00 && cp <= 0x9fff;
    if (isCjk) cjk += 1;
    if (
      ch === '\n' || ch === '\r' || ch === '\t' ||
      (cp >= 0x20 && cp <= 0x7e) || // ASCII 可打印
      (cp >= 0x3000 && cp <= 0x303f) || // CJK 标点
      (cp >= 0xff00 && cp <= 0xffef) || // 全角字符
      isCjk
    ) {
      reasonable += 1;
    }
  }
  return { cjk, ratio: total === 0 ? 0 : reasonable / total };
}

// 老中文编码启发式：严格解码通过 + 足量汉字 + 可读字符占比高才采信。
function legacyCjkGuess(buf) {
  if (buf.length < 32) return null;
  let highBytes = 0;
  for (const byte of buf) if (byte >= 0x80) highBytes += 1;
  if (highBytes < 8) return null;

  // GB18030 是 GBK 的超集；中文 Windows 上的老日志最常见。
  for (const label of ['gb18030', 'gbk', 'big5']) {
    const decoded = strictPrefix(label, buf, 3);
    if (!decoded) continue;
    const { cjk, ratio } = isReasonableText(decoded.text);
    if (cjk >= 2 && ratio > 0.9) {
      return {
        encoding: label === 'gb18030' ? 'gb18030' : label,
        confidence: Math.min(0.95, 0.55 + cjk / Math.max(32, decoded.text.length)),
      };
    }
  }
  return null;
}

/**
 * 探测编码。只分析传入的 sample（调用方应只传开头一小段）。
 * 返回 { encoding, source, confidence, sampledBytes, ext, ... }。
 * source: 'bom' | 'utf8-validity' | 'sample-heuristic' | 'extension' | 'default'
 */
export function detectEncoding(sample, options = {}) {
  const buf = Buffer.isBuffer(sample) ? sample : Buffer.from(sample ?? []);
  const ext = String(options.ext ?? extensionOf(options.name ?? '')).toLowerCase();
  const base = { sampledBytes: buf.length, ext };

  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { ...base, encoding: 'utf-8', source: 'bom', confidence: 1, bom: 'utf-8' };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { ...base, encoding: 'utf-16le', source: 'bom', confidence: 1, bom: 'utf-16le' };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { ...base, encoding: 'utf-16be', source: 'bom', confidence: 1, bom: 'utf-16be' };
  }

  const utf8 = strictPrefix('utf-8', buf, 3);
  if (utf8) {
    return {
      ...base,
      encoding: 'utf-8',
      source: 'utf8-validity',
      confidence: buf.length >= 256 ? 0.99 : 0.9,
      truncatedTail: utf8.trimmedTail,
    };
  }

  const legacy = legacyCjkGuess(buf);
  if (legacy) {
    return { ...base, encoding: legacy.encoding, source: 'sample-heuristic', confidence: legacy.confidence };
  }

  const fallback = options.defaultEncoding ?? DEFAULT_ENCODING_BY_EXT[ext] ?? FALLBACK_ENCODING;
  return {
    ...base,
    encoding: fallback,
    source: ext && DEFAULT_ENCODING_BY_EXT[ext] ? 'extension' : 'default',
    confidence: 0.6,
  };
}

// 用探测结果把整段预览字节解码成字符串（非致命：个别坏字节用替换符，不拖垮预览）。
export function decodePreview(buffer, detection) {
  const encoding = detection?.encoding ?? FALLBACK_ENCODING;
  return new TextDecoder(encoding, { fatal: false }).decode(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
}
