#!/usr/bin/env node
// preview/bench/preview-bench.mjs
//
// 三轮优化的量化对照。默认按反馈叙述的规模生成 300MB 级日志（约 150 万行、
// 每行约 200 字节），gzip 后分别测量：
//   第 0 轮  旧路径：gunzipSync 整文件 + 全文件严格 UTF-8 扫描（编码探测旧实现）
//   第 1 轮  按需解压：文件源会话只读前 200 行，记录喂入/产出字节与耗时
//   第 2 轮  分段编码探测：4KB 样本单次耗时 vs 全文件扫描
//   第 3 轮  块对齐：32KiB 共用块的对齐情况 vs 32KiB/4KiB 错配
//
// 结果写入 preview/bench/preview-baseline.json，preview/PERF.md 引用其中数字。
// 用法：node preview/bench/preview-bench.mjs
// 环境变量：PREVIEW_BENCH_PLAIN_BYTES（默认 300000000）、PREVIEW_BENCH_ITER（默认 11）、
//          PREVIEW_BENCH_DIR（默认 os.tmpdir()/preview-bench）。

import zlib from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { pipeline } from 'node:stream/promises';
import { createWriteStream, createReadStream } from 'node:fs';

import {
  PREVIEW_LINE_LIMIT,
  PREVIEW_CHUNK_BYTES,
  COMPRESSED_READ_BYTES,
  ENCODING_SAMPLE_BYTES,
  estimatePreviewBytes,
  takeFirstLines,
  PreviewDecompressionSession,
  detectEncoding,
  chunkBuffer,
  ChunkAssembler,
  alignRenderBlocks,
  previewFirstScreen,
} from '../src/pipeline.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_JSON = path.join(__dirname, 'preview-baseline.json');

const TARGET_PLAIN_BYTES = Number(process.env.PREVIEW_BENCH_PLAIN_BYTES || 300_000_000);
const ITERATIONS = Number(process.env.PREVIEW_BENCH_ITER || 11);
const BENCH_DIR = process.env.PREVIEW_BENCH_DIR || path.join(os.tmpdir(), 'preview-bench');
const PLAIN_PATH = path.join(BENCH_DIR, 'bench-fixture.log');
const GZ_PATH = path.join(BENCH_DIR, 'bench-fixture.log.gz');

const WORDS = ['request', 'response', 'cache', 'flush', 'retry', 'timeout', 'worker', 'queue',
  'session', 'index', 'buffer', 'socket', 'config', 'metric', 'trace', 'commit',
  'customer', 'order', 'payment', 'inventory', 'gateway', 'render', 'decode', 'chunk'];
const LEVELS = ['INFO', 'INFO', 'INFO', 'WARN', 'ERROR', 'DEBUG'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return {
    runs: values.length,
    minMs: Number(Math.min(...values).toFixed(3)),
    medianMs: Number(median.toFixed(3)),
    meanMs: Number(mean.toFixed(3)),
  };
}

async function generateFixture() {
  await fsp.mkdir(BENCH_DIR, { recursive: true });
  const rand = mulberry32(0x51a7);
  const out = createWriteStream(PLAIN_PATH);
  // 每批写盘：处理背压，并把本次的 error/drain 监听成对移除，避免监听器累积。
  const writeBatch = (buffer) => new Promise((resolve, reject) => {
    const onError = (err) => {
      out.removeListener('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      out.removeListener('error', onError);
      resolve();
    };
    out.once('error', onError);
    if (out.write(buffer)) {
      out.removeListener('error', onError);
      resolve();
    } else {
      out.once('drain', onDrain);
    }
  });

  let written = 0;
  let lineNo = 0;
  let batch = [];
  const BATCH_LINES = 4096;

  while (written < TARGET_PLAIN_BYTES) {
    const width = 190 + Math.floor(rand() * 30); // 每行约 190~219 字节
    const ts = `2026-12-08T00:00:${String(Math.floor(rand() * 60)).padStart(2, '0')}.${String(Math.floor(rand() * 1000)).padStart(3, '0')}Z`;
    let line = `[${String(lineNo).padStart(9, '0')}] ${ts} ${LEVELS[Math.floor(rand() * LEVELS.length)]} `;
    while (line.length < width - 1) {
      line += `${WORDS[Math.floor(rand() * WORDS.length)]}-${Math.floor(rand() * 9999)} `;
    }
    line = `${line.slice(0, width - 1)}\n`;
    batch.push(line);
    written += line.length;
    lineNo += 1;
    if (batch.length >= BATCH_LINES) {
      await writeBatch(Buffer.from(batch.join(''), 'utf8'));
      batch = [];
    }
  }
  if (batch.length) await writeBatch(Buffer.from(batch.join(''), 'utf8'));
  await new Promise((resolve, reject) => {
    out.once('finish', resolve);
    out.once('error', reject);
    out.end();
  });

  const plainStat = await fsp.stat(PLAIN_PATH);
  console.log(`[fixture] 明文 ${plainStat.size} 字节，${lineNo} 行 -> ${PLAIN_PATH}`);

  const tGz0 = performance.now();
  await pipeline(createReadStream(PLAIN_PATH), zlib.createGzip({ level: 6 }), createWriteStream(GZ_PATH));
  const gzStat = await fsp.stat(GZ_PATH);
  console.log(`[fixture] gzip(level=6) ${gzStat.size} 字节，耗时 ${(performance.now() - tGz0).toFixed(0)} ms -> ${GZ_PATH}`);
  return { plainBytes: plainStat.size, lines: lineNo, compressedBytes: gzStat.size };
}

async function main() {
  console.log('== preview 三轮优化基准 ==');
  const fixture = await generateFixture();

  const plainBuf = await fsp.readFile(PLAIN_PATH);
  const compressed = await fsp.readFile(GZ_PATH);
  if (plainBuf.length !== fixture.plainBytes || compressed.length !== fixture.compressedBytes) {
    throw new Error('夹具大小与统计不一致');
  }

  const budgetBytes = estimatePreviewBytes(PREVIEW_LINE_LIMIT, 200);

  // ---- 第 0 轮：整文件解压（旧的 42% 平顶） ----
  console.log(`[round0] gunzipSync 整文件 × 5 ...`);
  const decompressRuns = [];
  let fullDecompressed = null;
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    fullDecompressed = zlib.gunzipSync(compressed);
    decompressRuns.push(performance.now() - t0);
  }
  const baselineDecompress = summarize(decompressRuns);
  const fullDecompressOracle = fullDecompressed.length === plainBuf.length
    && fullDecompressed.equals(plainBuf);
  console.log(`[round0] 整文件解压中位数 ${baselineDecompress.medianMs} ms，oracle 一致=${fullDecompressOracle}`);

  // ---- 第 0 轮：全文件编码扫描（旧的第二块厚平顶） ----
  console.log(`[round0] 全文件严格 UTF-8 扫描 × 5 ...`);
  const scanRuns = [];
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    new TextDecoder('utf-8', { fatal: true }).decode(plainBuf);
    scanRuns.push(performance.now() - t0);
  }
  const baselineEncodingScan = summarize(scanRuns);
  console.log(`[round0] 全文件编码扫描中位数 ${baselineEncodingScan.medianMs} ms`);

  // 旧路径从整文件结果里取前 200 行（本身很便宜，但计入流水线）
  const tExtract0 = performance.now();
  const oldFirstScreen = takeFirstLines(plainBuf, PREVIEW_LINE_LIMIT);
  const extractMs = performance.now() - tExtract0;

  // ---- 第 1 轮：按需解压（文件源、有状态会话、默认 8KiB 喂块） ----
  console.log(`[round1] 按需 readLines(200) × ${ITERATIONS}（每次新会话）...`);
  const readRuns = [];
  let representative = null;
  for (let i = 0; i < ITERATIONS; i += 1) {
    const session = await PreviewDecompressionSession.fromFile(GZ_PATH, { feedBytes: COMPRESSED_READ_BYTES });
    const t0 = performance.now();
    const result = await session.readLines(PREVIEW_LINE_LIMIT);
    readRuns.push(performance.now() - t0);
    representative = result;
    await session.close();
  }
  const optimizedRead = summarize(readRuns);
  const screenOracle = representative.screen.equals(oldFirstScreen.screen);
  console.log(`[round1] 首屏读取中位数 ${optimizedRead.medianMs} ms；`
    + `screen=${representative.screen.length}B 行=${representative.lineCount}；`
    + `喂压缩 ${representative.metrics.compressedBytesFed}B / ${representative.metrics.feeds} 块；`
    + `产出 ${representative.metrics.decompressedBytes}B；与整文件前 200 行一致=${screenOracle}`);

  // ---- 第 2 轮：分段编码探测 ----
  const sample = representative.screen.subarray(0, ENCODING_SAMPLE_BYTES);
  const detection = detectEncoding(sample, { name: 'bench-fixture.log' });
  const DETECT_ITERS = 2000;
  const tDet0 = performance.now();
  for (let i = 0; i < DETECT_ITERS; i += 1) detectEncoding(sample, { name: 'bench-fixture.log' });
  const detectTotalMs = performance.now() - tDet0;
  const sampleDetectPerCallMs = detectTotalMs / DETECT_ITERS;
  console.log(`[round2] 样本探测 ${detection.encoding}/${detection.source}，`
    + `${sample.length}B，单次 ${sampleDetectPerCallMs.toFixed(4)} ms`);

  // ---- 第 3 轮：块对齐 ----
  const tChunk0 = performance.now();
  const wireChunks = chunkBuffer(representative.screen, PREVIEW_CHUNK_BYTES);
  const assembler = new ChunkAssembler(PREVIEW_CHUNK_BYTES);
  const reassembled = [];
  for (const chunk of wireChunks) reassembled.push(...assembler.push(chunk));
  reassembled.push(...assembler.flush());
  const chunkRoundtripOk = Buffer.concat(reassembled).equals(representative.screen);
  const chunkMs = performance.now() - tChunk0;
  const alignedMatch = alignRenderBlocks(representative.screen, {
    serverChunkSize: PREVIEW_CHUNK_BYTES,
    renderChunkSize: PREVIEW_CHUNK_BYTES,
  });
  const alignedMismatch = alignRenderBlocks(representative.screen, {
    serverChunkSize: PREVIEW_CHUNK_BYTES,
    renderChunkSize: 4096,
  });
  console.log(`[round3] ${PREVIEW_CHUNK_BYTES}B 块：${wireChunks.length} 块，往返一致=${chunkRoundtripOk}；`
    + `对齐错位 ${alignedMatch.misalignedBoundaries}；32K/4K 错配错位 ${alignedMismatch.misalignedBoundaries}`);

  // ---- 端到端流水线（previewFirstScreen 走文件路径，含探测/解码/分块） ----
  console.log(`[e2e] previewFirstScreen × ${ITERATIONS} ...`);
  const e2eTotal = [];
  const e2eDecompress = [];
  const e2eDetect = [];
  let e2eLast = null;
  for (let i = 0; i < ITERATIONS; i += 1) {
    const t0 = performance.now();
    const result = await previewFirstScreen(GZ_PATH, { name: 'bench-fixture.log' });
    e2eTotal.push(performance.now() - t0);
    e2eDecompress.push(result.timings.decompressMs);
    e2eDetect.push(result.timings.detectMs);
    e2eLast = result;
    await result.close();
  }
  const e2eTotalStats = summarize(e2eTotal);
  const e2eDecompressMedian = summarize(e2eDecompress).medianMs;
  const e2eDetectMedian = summarize(e2eDetect).medianMs;
  const e2eLinesOk = e2eLast.lines.length === PREVIEW_LINE_LIMIT;

  // ---- 汇总比值 ----
  const naiveTotalMedian = baselineDecompress.medianMs + baselineEncodingScan.medianMs + extractMs;
  const optimizedTotalMedian = e2eTotalStats.medianMs;
  const speedup = naiveTotalMedian / optimizedTotalMedian;
  const naiveDecompressShare = baselineDecompress.medianMs / naiveTotalMedian;
  const optimizedDecompressShare = e2eDecompressMedian / optimizedTotalMedian;

  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      hostname: os.hostname(),
    },
    configuration: {
      targetPlainBytes: TARGET_PLAIN_BYTES,
      iterations: ITERATIONS,
      gzipLevel: 6,
      firstScreenLines: PREVIEW_LINE_LIMIT,
      avgLineBytesAssumed: 200,
      estimatedBudgetBytes: budgetBytes,
      compressedReadBytes: COMPRESSED_READ_BYTES,
      previewChunkBytes: PREVIEW_CHUNK_BYTES,
      encodingSampleBytes: ENCODING_SAMPLE_BYTES,
      fixtureDir: BENCH_DIR,
    },
    fixture,
    correctness: {
      fullGunzipEqualsPlain: fullDecompressOracle,
      partialScreenEqualsFullFirst200: screenOracle,
      chunkRoundtripEqualsScreen: chunkRoundtripOk,
      e2eLineCount: e2eLast.lines.length,
      e2eLinesOk,
    },
    rounds: {
      round0Naive: {
        fullDecompressMs: baselineDecompress,
        fullEncodingScanMs: baselineEncodingScan,
        extractFirst200Ms: Number(extractMs.toFixed(4)),
        totalMedianMs: Number(naiveTotalMedian.toFixed(3)),
        decompressShare: Number(naiveDecompressShare.toFixed(4)),
      },
      round1OnDemandDecompress: {
        readFirstScreenMs: optimizedRead,
        representative: {
          screenBytes: representative.screen.length,
          lineCount: representative.lineCount,
          feeds: representative.metrics.feeds,
          compressedBytesFed: representative.metrics.compressedBytesFed,
          decompressedBytesProduced: representative.metrics.decompressedBytes,
          compressedFedRatioOfFile: Number((representative.metrics.compressedBytesFed / fixture.compressedBytes).toFixed(6)),
          decompressedRatioOfPlain: Number((representative.metrics.decompressedBytes / fixture.plainBytes).toFixed(8)),
          screenRatioOfPlain: Number((representative.screen.length / fixture.plainBytes).toFixed(8)),
        },
      },
      round2SegmentedEncoding: {
        detection: { encoding: detection.encoding, source: detection.source, confidence: detection.confidence },
        sampleBytes: sample.length,
        perCallMs: Number(sampleDetectPerCallMs.toFixed(5)),
        fullScanMedianMs: baselineEncodingScan.medianMs,
        scanBytesReduction: Number((1 - sample.length / plainBuf.length).toFixed(6)),
        e2eDetectMedianMs: e2eDetectMedian,
      },
      round3ChunkAlignment: {
        chunkMs: Number(chunkMs.toFixed(4)),
        sharedChunkBytes: PREVIEW_CHUNK_BYTES,
        wireChunkCount: wireChunks.length,
        matched: { misalignedBoundaries: alignedMatch.misalignedBoundaries, aligned: alignedMatch.aligned },
        mismatch32kServer4kRender: {
          renderBlocks: alignedMismatch.renderBlocks,
          misalignedBoundaries: alignedMismatch.misalignedBoundaries,
        },
        e2eWireChunkCount: e2eLast.wireChunkCount,
      },
      endToEndOptimized: {
        totalMs: e2eTotalStats,
        decompressMedianMs: e2eDecompressMedian,
        detectMedianMs: e2eDetectMedian,
        decompressShare: Number(optimizedDecompressShare.toFixed(4)),
      },
    },
    comparison: {
      naiveTotalMedianMs: Number(naiveTotalMedian.toFixed(3)),
      optimizedTotalMedianMs: Number(optimizedTotalMedian.toFixed(3)),
      speedupMedianRatio: Number(speedup.toFixed(2)),
      naiveDecompressShare: Number(naiveDecompressShare.toFixed(4)),
      optimizedDecompressShare: Number(optimizedDecompressShare.toFixed(4)),
    },
    // 任务反馈叙述里的原始环境数字，作为目标/对照背景；不是本机实测。
    storyFigures: {
      note: '来自用户反馈叙述中原始剖析环境的数字，仅作问题规模与优化目标的背景，未在本机复测。',
      firstScreenLines: 200,
      approxFirstScreenBytes: 40000,
      flatTopDecompressShareBefore: 0.42,
      decompressShareAfterOnDemand: 0.03,
      totalMsBefore: 1200,
      totalMsAfterThreeRounds: 40,
      rounds: 3,
      method: '每轮在火焰图上取当前最高的厚平顶（重复劳动），改完再看下一块。',
    },
  };

  fs.writeFileSync(OUT_JSON, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n== 对照结论（本机实测中位数） ==');
  console.log(`  旧路径总耗时（整解压+全扫描+取行）: ${report.comparison.naiveTotalMedianMs} ms`);
  console.log(`  三轮优化端到端总耗时:              ${report.comparison.optimizedTotalMedianMs} ms`);
  console.log(`  加速比: ${report.comparison.speedupMedianRatio}×`);
  console.log(`  解压占比: 旧 ${(naiveDecompressShare * 100).toFixed(1)}% -> 新 ${(optimizedDecompressShare * 100).toFixed(1)}%`);
  console.log(`  首屏实际解压产出 ${representative.metrics.decompressedBytes}B / 明文 ${fixture.plainBytes}B`
    + `（${(representative.metrics.decompressedBytes / fixture.plainBytes * 100).toFixed(4)}%）`);
  console.log(`\nJSON 已写入 ${OUT_JSON}`);

  if (!fullDecompressOracle || !screenOracle || !chunkRoundtripOk || !e2eLinesOk) {
    console.error('正确性校验失败：', { fullDecompressOracle, screenOracle, chunkRoundtripOk, e2eLinesOk });
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
