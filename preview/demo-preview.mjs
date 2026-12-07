#!/usr/bin/env node
// preview/demo-preview.mjs
//
// 三轮优化的可运行演示（小夹具，秒级完成）：
//   node preview/demo-preview.mjs
// 完整的 300MB 对照数据由 preview/bench/preview-bench.mjs 产生。

import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import {
  PREVIEW_LINE_LIMIT,
  COMPRESSED_READ_BYTES,
  PREVIEW_CHUNK_BYTES,
  estimatePreviewBytes,
  previewFirstScreen,
  detectEncoding,
  chunkBuffer,
  ChunkAssembler,
  alignRenderBlocks,
  PreviewDecompressionSession,
} from './src/pipeline.mjs';

function variedLog(lineCount, avgWidth = 200, seed = 42) {
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const words = ['request', 'response', 'cache', 'flush', 'retry', 'timeout', 'worker', 'queue',
    'session', 'index', 'buffer', 'socket', 'config', 'metric', 'trace', 'commit'];
  const lines = [];
  for (let i = 0; i < lineCount; i += 1) {
    const want = Math.max(40, Math.round(avgWidth * (0.6 + rand() * 0.8)));
    let line = `[${String(i).padStart(7, '0')}] 2026-12-08T00:00:00Z `;
    while (line.length < want - 1) line += ` ${words[Math.floor(rand() * words.length)]}-${Math.floor(rand() * 9999)}`;
    lines.push(line.slice(0, want - 1) + '\n');
  }
  return Buffer.from(lines.join(''), 'utf8');
}

function ms(value) {
  return value.toFixed(2).padStart(9);
}

function timed(label, fn) {
  const t0 = performance.now();
  const result = fn();
  const dt = performance.now() - t0;
  console.log(`  ${label}: ${ms(dt)} ms`);
  return { result, dt };
}

console.log('='.repeat(72));
console.log('文件预览首屏优化演示（三轮，火焰图驱动）');
console.log('='.repeat(72));

const LINE_COUNT = 4000;
const plain = variedLog(LINE_COUNT);
const compressed = zlib.gzipSync(plain, { level: 6 });
const needBytes = estimatePreviewBytes(PREVIEW_LINE_LIMIT);
console.log(`\n夹具：${LINE_COUNT} 行日志，明文 ${(plain.length / 1024).toFixed(1)} KB，`
  + `gzip 后 ${(compressed.length / 1024).toFixed(1)} KB`);
console.log(`首屏约定：前 ${PREVIEW_LINE_LIMIT} 行；按 200 字节/行估算需要 ${needBytes} 字节（约 ${(needBytes / 1024).toFixed(1)} KiB）`);

// ---------- 旧路径：整文件一次解压 + 全文件编码扫描 ----------
console.log('\n[第 0 轮] 旧路径：为 200 行把整个文件一次解开，编码探测扫全文件');
const baselineDecomp = timed('zlib.gunzipSync（整文件解压）', () => zlib.gunzipSync(compressed));
const baselineScan = timed('严格 UTF-8 扫描全文件做编码探测', () => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(plain); } catch { return null; }
});
console.log(`  整文件解压产出 ${baselineDecomp.result.length} 字节；`
  + `扫描 ${plain.length} 字节；首屏实际只需前 ${needBytes} 字节量级`);

// ---------- 第一轮：按需解压，状态跨读保留 ----------
console.log('\n[第 1 轮] 按需解压：有状态会话只取首屏，解压器不重置');
console.log(`  压缩源喂块大小 ${COMPRESSED_READ_BYTES} 字节/块（与第三轮的 32KiB 线网块是不同层面）`);
const session = await PreviewDecompressionSession.fromBuffer(compressed, { feedBytes: COMPRESSED_READ_BYTES });
const t1 = performance.now();
const first = await session.readLines(PREVIEW_LINE_LIMIT);
const round1Ms = performance.now() - t1;
console.log(`  readLines(200) 耗时 ${ms(round1Ms)} ms`);
console.log(`  实际首屏 ${first.screen.length} 字节 / ${first.lineCount} 行；`
  + `喂入压缩字节 ${first.metrics.compressedBytesFed}（${first.metrics.feeds} 次喂块）；`
  + `解压器累计产出 ${first.metrics.decompressedBytes} 字节`);
console.log(`  压缩字节消耗占整文件 ${(100 * first.metrics.compressedBytesFed / compressed.length).toFixed(2)}%；`
  + `解压产出占明文 ${(100 * first.metrics.decompressedBytes / plain.length).toFixed(2)}%`);

const t2 = performance.now();
const second = await session.readLines(PREVIEW_LINE_LIMIT);
const round1bMs = performance.now() - t2;
console.log(`  续读第 201-400 行：${second.lineCount} 行，耗时 ${ms(round1bMs)} ms，`
  + `压缩偏移 ${first.compressedOffset} -> ${second.compressedOffset}（同一解压器实例）`);
const oracle = plain.toString('utf8').split('\n');
const ok201 = second.lines.every((line, i) => line.toString('utf8').replace(/\n$/, '') === oracle[200 + i]);
console.log(`  续读内容与整文件 oracle 第 201-400 行逐行一致：${ok201 ? '是 ✓' : '否 ✗'}`);
await session.close();

// ---------- 第二轮：分段编码探测 ----------
console.log('\n[第 2 轮] 分段编码探测：只看开头 4KB，判不出走扩展名默认');
const sample = first.screen.subarray(0, 4096);
const det = detectEncoding(sample, { name: 'app.log' });
const t3 = performance.now();
for (let i = 0; i < 1000; i += 1) detectEncoding(sample, { name: 'app.log' });
const detectMs = (performance.now() - t3) / 1000;
console.log(`  探测结论：encoding=${det.encoding} source=${det.source} confidence=${det.confidence}`);
console.log(`  样本 ${det.sampledBytes} 字节；单次探测约 ${detectMs.toFixed(3)} ms`);
console.log(`  对比全文件扫描 ${baselineScan.dt.toFixed(2)} ms：扫描量从 ${plain.length} 字节降到 ${det.sampledBytes} 字节`);

// ---------- 第三轮：块大小对齐 ----------
console.log('\n[第 3 轮] 服务端分块与前端渲染共用 PREVIEW_CHUNK_BYTES');
const serverChunks = chunkBuffer(first.screen, PREVIEW_CHUNK_BYTES);
const assembler = new ChunkAssembler(PREVIEW_CHUNK_BYTES);
const rendered = [];
for (const c of serverChunks) rendered.push(...assembler.push(c));
rendered.push(...assembler.flush());
const aligned = alignRenderBlocks(first.screen, { serverChunkSize: PREVIEW_CHUNK_BYTES, renderChunkSize: PREVIEW_CHUNK_BYTES });
const mismatched = alignRenderBlocks(first.screen, { serverChunkSize: PREVIEW_CHUNK_BYTES, renderChunkSize: 4 * 1024 });
console.log(`  共用 ${PREVIEW_CHUNK_BYTES}B：服务端 ${serverChunks.length} 块，前端装配 ${assembler.outputBlocks} 块，`
  + `错位切点 ${aligned.misalignedBoundaries}（完全对齐）`);
console.log(`  若前端用 4KiB（不一致）：渲染块 ${mismatched.renderBlocks} 个，`
  + `错位切点 ${mismatched.misalignedBoundaries} 个 → 这些边界要额外切开`);
console.log(`  装配往返逐字节一致：${Buffer.concat(rendered).equals(first.screen) ? '是 ✓' : '否 ✗'}`);

// ---------- 端到端流水线 ----------
console.log('\n[汇总] previewFirstScreen 端到端（含探测/解码/分块）');
const e2e = await previewFirstScreen(compressed, { name: 'app.log' });
console.log(`  总耗时 ${ms(e2e.timings.totalMs)} ms`);
console.log(`    按需解压/读取 ${ms(e2e.timings.decompressMs)} ms；`
  + `编码探测 ${ms(e2e.timings.detectMs)} ms；解码+分块 ${ms(e2e.timings.decodeAndChunkMs)} ms`);
console.log(`  返回 ${e2e.lines.length} 行、${e2e.wireChunkCount} 个线网块；首行：${e2e.lines[0].slice(0, 80)}...`);
await e2e.close();

console.log('\n' + '='.repeat(72));
console.log('演示完成。完整 300MB 对照与结构化指标见 preview/bench/preview-bench.mjs');
console.log('='.repeat(72));
