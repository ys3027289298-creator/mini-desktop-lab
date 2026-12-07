// preview/src/pipeline.mjs
//
// 文件预览首屏的优化流水线（三轮，每轮都先在火焰图上找当前最高的那块平顶）：
//
//   第一轮  按需解压   decompress.mjs
//           按 行数 × 每行平均字节数 估预算（200 行 ≈ 40KB），
//           有状态解压器只解首屏，跨 readLines 保持 inflate 状态、按偏移续读。
//   第二轮  分段探测   encoding.mjs
//           只对解出前缀的前 ENCODING_SAMPLE_BYTES（4KB）判编码；
//           BOM / 严格 UTF-8 / 中文启发式都判不出时走扩展名默认。
//   第三轮  块对齐     chunking.mjs
//           服务端分块与前端渲染装配共用 PREVIEW_CHUNK_BYTES，
//           边界完全重合，不为块大小不一致多切。
//
// 本文件同时是三个子模块的桶导出，测试与脚本可以只从这里引。

import {
  PreviewDecompressionSession,
  PREVIEW_LINE_LIMIT,
  DEFAULT_AVG_LINE_BYTES,
  COMPRESSED_READ_BYTES,
  estimatePreviewBytes,
  takeFirstLines,
  countNewlines,
  createBufferSource,
  createFileSource,
} from './decompress.mjs';
import {
  detectEncoding,
  decodePreview,
  ENCODING_SAMPLE_BYTES,
  DEFAULT_ENCODING_BY_EXT,
  extensionOf,
  FALLBACK_ENCODING,
} from './encoding.mjs';
import {
  PREVIEW_CHUNK_BYTES,
  chunkBuffer,
  chunkCount,
  ChunkAssembler,
  createRenderBatcher,
  alignRenderBlocks,
} from './chunking.mjs';

export {
  PreviewDecompressionSession,
  PREVIEW_LINE_LIMIT,
  DEFAULT_AVG_LINE_BYTES,
  COMPRESSED_READ_BYTES,
  estimatePreviewBytes,
  takeFirstLines,
  countNewlines,
  createBufferSource,
  createFileSource,
};
export {
  detectEncoding,
  decodePreview,
  ENCODING_SAMPLE_BYTES,
  DEFAULT_ENCODING_BY_EXT,
  extensionOf,
  FALLBACK_ENCODING,
};
export {
  PREVIEW_CHUNK_BYTES,
  chunkBuffer,
  chunkCount,
  ChunkAssembler,
  createRenderBatcher,
  alignRenderBlocks,
};

// 首屏行数：与产品约定一致，第一屏只显示前 200 行。
export const FIRST_SCREEN_LINES = PREVIEW_LINE_LIMIT;

// 把解码后的文本切成展示行；屏幕缓冲以行尾换行结束时 split 会带一个空尾串，去掉。
export function splitDisplayLines(text) {
  const lines = String(text).split(/\r\n|\n|\r/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// 前端按块解码线网字节：块边界可能切断多字节字符，非末块用 stream 模式接续。
export function decodeWireBlocks(blocks, encoding) {
  const decoder = new TextDecoder(encoding ?? FALLBACK_ENCODING, { fatal: false });
  let output = '';
  for (let i = 0; i < blocks.length; i += 1) {
    output += decoder.decode(blocks[i], { stream: i < blocks.length - 1 });
  }
  output += decoder.decode();
  return output;
}

/**
 * 跑一遍首屏预览流水线。
 *
 * @param {Buffer|Uint8Array|string} sourceOrBuffer 压缩字节，或 .gz 文件路径
 * @param {object} [options]
 * @param {number} [options.lineLimit=200]          首屏行数
 * @param {number} [options.avgLineBytes=200]        每行平均字节数（预算用）
 * @param {number} [options.chunkBytes=PREVIEW_CHUNK_BYTES] 服务端/前端共用块大小
 * @param {number} [options.encodingSampleBytes=4096] 编码探测样本长度
 * @param {string} [options.name]                     文件名（扩展名默认编码用）
 * @param {string} [options.ext]                      直接给扩展名（优先于 name）
 * @param {string} [options.defaultEncoding]         覆盖扩展名默认编码
 * @param {PreviewDecompressionSession} [options.session] 复用已有会话（续读场景）
 * @returns {Promise<object>} 首屏行、编码结论、线网块、各阶段耗时与解压指标；
 *          返回的 session 保持存活，可继续 readLines() 翻页。
 */
export async function previewFirstScreen(sourceOrBuffer, options = {}) {
  const lineLimit = options.lineLimit ?? PREVIEW_LINE_LIMIT;
  const avgLineBytes = options.avgLineBytes ?? DEFAULT_AVG_LINE_BYTES;
  const chunkBytes = options.chunkBytes ?? PREVIEW_CHUNK_BYTES;
  const encodingSampleBytes = options.encodingSampleBytes ?? ENCODING_SAMPLE_BYTES;

  const estimatedBytes = estimatePreviewBytes(lineLimit, avgLineBytes);

  const ownsSession = options.session === undefined;
  const session = options.session
    ?? (typeof sourceOrBuffer === 'string'
      ? await PreviewDecompressionSession.fromFile(sourceOrBuffer, options)
      : await PreviewDecompressionSession.fromBuffer(sourceOrBuffer, options));

  const startedAt = performance.now();
  const read = await session.readLines(lineLimit);
  const decompressEndedAt = performance.now();

  const screen = read.screen;

  // 第二轮：只对前缀的一小段做编码探测。
  const sampleLength = Math.min(encodingSampleBytes, screen.length);
  const encoding = detectEncoding(screen.subarray(0, sampleLength), {
    name: options.name,
    ext: options.ext,
    defaultEncoding: options.defaultEncoding,
  });
  const detectEndedAt = performance.now();

  // 解码 + 切展示行 + 第三轮的服务端分块（块大小与前端装配器同一常量）。
  const text = decodePreview(screen, encoding);
  const lines = splitDisplayLines(text);
  const wireChunks = chunkBuffer(screen, chunkBytes);
  const finishedAt = performance.now();

  return {
    lines,
    text,
    encoding,
    estimatedBytes,
    screenBytes: screen.length,
    lineLimit,
    chunkBytes,
    wireChunkCount: wireChunks.length,
    wireChunks,
    timings: {
      decompressMs: decompressEndedAt - startedAt,
      detectMs: detectEndedAt - decompressEndedAt,
      decodeAndChunkMs: finishedAt - detectEndedAt,
      totalMs: finishedAt - startedAt,
    },
    metrics: read.metrics,
    compressedOffset: read.compressedOffset,
    decodedOffset: read.decodedOffset,
    finished: read.finished,
    session,
    async close() {
      if (ownsSession) await session.close();
    },
  };
}
