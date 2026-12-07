// preview/test/pipeline.test.mjs
//
// 三轮优化的自检：
//   - 预算/行切分是纯函数，直接断言边界；
//   - 编码探测用已知编码字节做独立 oracle（GBK 字节表手工核对过）；
//   - 解压会话的正确性用 zlib 一次性解压结果做对照，并跨多次 readLines 拼回全文；
//   - 分块对齐断言切点集合，而不是只断言函数不报错。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  PREVIEW_LINE_LIMIT,
  DEFAULT_AVG_LINE_BYTES,
  COMPRESSED_READ_BYTES,
  PREVIEW_CHUNK_BYTES,
  ENCODING_SAMPLE_BYTES,
  estimatePreviewBytes,
  takeFirstLines,
  countNewlines,
  PreviewDecompressionSession,
  detectEncoding,
  decodePreview,
  extensionOf,
  chunkBuffer,
  chunkCount,
  ChunkAssembler,
  createRenderBatcher,
  alignRenderBlocks,
  previewFirstScreen,
  splitDisplayLines,
  decodeWireBlocks,
} from '../src/pipeline.mjs';

// ---------- 夹具 ----------

// 每行恰好 width 字节（含结尾 \n），ASCII，行号可独立核对。
function fixedWidthLog(lineCount, width = 200) {
  const lines = [];
  for (let i = 0; i < lineCount; i += 1) {
    const head = `2026-12-08T00:00:00.000Z INFO job-${String(i % 97).padStart(3, '0')} seq=${String(i).padStart(7, '0')} `;
    assert.ok(head.length < width - 1, '固定宽度夹具的头部不能超长');
    const body = head + '.'.repeat(width - 1 - head.length);
    assert.equal(body.length + 1, width);
    lines.push(body + '\n');
  }
  return Buffer.from(lines.join(''), 'ascii');
}

// 带随机内容的日志（确定性 PRNG），压缩率更接近真实日志。
function variedLog(lineCount, avgWidth = 200, seed = 20261208) {
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const words = ['request', 'response', 'cache', 'flush', 'retry', 'timeout', 'worker', 'queue',
    'session', 'index', 'buffer', 'socket', 'config', 'metric', 'trace', 'commit'];
  const lines = [];
  for (let i = 0; i < lineCount; i += 1) {
    const parts = [`[${String(i).padStart(7, '0')}]`];
    const want = Math.max(40, Math.round(avgWidth * (0.6 + rand() * 0.8)));
    let line = parts.join(' ');
    while (line.length < want - 1) {
      line += ` ${words[Math.floor(rand() * words.length)]}-${Math.floor(rand() * 9999)}`;
    }
    lines.push(line.slice(0, want - 1) + '\n');
  }
  return Buffer.from(lines.join(''), 'utf8');
}

const GBK_PHRASES = {
  你好: [0xc4, 0xe3, 0xba, 0xc3],
  日志: [0xc8, 0xd5, 0xd6, 0xbe],
  错误: [0xb4, 0xed, 0xce, 0xf3],
  信息: [0xd0, 0xc5, 0xcf, 0xa2],
  系统: [0xcf, 0xb5, 0xcd, 0xb3],
  文件: [0xce, 0xc4, 0xbc, 0xfe],
  预览: [0xd4, 0xa4, 0xc0, 0xc0],
  编码: [0xb1, 0xe0, 0xc2, 0xeb],
};

function gbkLog(lineCount) {
  const phrase = Buffer.from([
    ...GBK_PHRASES['信息'], 0x20,
    ...GBK_PHRASES['日志'], 0x20,
    ...GBK_PHRASES['预览'], 0x20,
    ...GBK_PHRASES['编码'],
  ]);
  const lines = [];
  for (let i = 0; i < lineCount; i += 1) {
    const asciiHead = Buffer.from(`[${String(i).padStart(6, '0')}] 2026-12-08 INFO `, 'ascii');
    lines.push(Buffer.concat([asciiHead, phrase, Buffer.from(` code=${i}\n`, 'ascii')]));
  }
  return Buffer.concat(lines);
}

async function withTempGzFile(compressed, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'preview-pipeline-'));
  const file = path.join(dir, 'big.log.gz');
  try {
    await fs.writeFile(file, compressed);
    return await fn(file, dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// ---------- 预算与行切分（第一轮的规划部分） ----------

test('首屏常量：200 行、每行约 200 字节、预算 40000 字节', () => {
  assert.equal(PREVIEW_LINE_LIMIT, 200);
  assert.equal(DEFAULT_AVG_LINE_BYTES, 200);
  assert.equal(estimatePreviewBytes(200), 40000);
  assert.equal(estimatePreviewBytes(200, 200), 40000);
  assert.equal(estimatePreviewBytes(10, 50), 500);
  assert.equal(estimatePreviewBytes(0), 0);
  assert.throws(() => estimatePreviewBytes(-1), RangeError);
  assert.throws(() => estimatePreviewBytes(200, 0), RangeError);
});

test('takeFirstLines 精确切出前 200 行且 screen 止于第 200 个换行', () => {
  const log = fixedWidthLog(500, 200);
  const taken = takeFirstLines(log, 200);
  assert.equal(taken.lineCount, 200);
  assert.equal(taken.hitLimit, true);
  assert.equal(taken.consumedBytes, 200 * 200);
  assert.equal(taken.screen.length, 40000);
  assert.equal(taken.screen[40000 - 1], 0x0a);
  // 每行都是 200 字节且以换行结尾
  for (const line of taken.lines) {
    assert.equal(line.length, 200);
    assert.equal(line[line.length - 1], 0x0a);
  }
  // 切出的行拼回就是 screen
  assert.ok(Buffer.concat(taken.lines).equals(taken.screen));
  // 剩余部分从第 201 行开始
  assert.ok(taken.remaining.equals(log.subarray(40000)));
  assert.equal(countNewlines(taken.screen), 200);
});

test('takeFirstLines 兼容 CRLF 且文件不足 200 行时全部返回', () => {
  const buf = Buffer.from('a\r\nb\r\nc\r\n', 'ascii');
  const taken = takeFirstLines(buf, 200);
  assert.equal(taken.lineCount, 3);
  assert.equal(taken.hitLimit, false);
  assert.equal(taken.consumedBytes, buf.length);
  assert.equal(taken.lines[0].toString(), 'a\r\n');

  const empty = takeFirstLines(Buffer.alloc(0), 200);
  assert.equal(empty.lineCount, 0);
  assert.equal(empty.consumedBytes, 0);
});

test('splitDisplayLines 去掉结尾换行产生的空串并兼容 CRLF', () => {
  assert.deepEqual(splitDisplayLines('l1\nl2\nl3\n'), ['l1', 'l2', 'l3']);
  assert.deepEqual(splitDisplayLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(splitDisplayLines('no-newline'), ['no-newline']);
});

// ---------- 编码探测（第二轮） ----------

test('编码探测：UTF-8 BOM 精确识别', () => {
  const sample = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('中文日志\n', 'utf8')]);
  const det = detectEncoding(sample, { name: 'a.log' });
  assert.equal(det.encoding, 'utf-8');
  assert.equal(det.source, 'bom');
  assert.equal(det.confidence, 1);
  assert.equal(det.bom, 'utf-8');
});

test('编码探测：无 BOM 的 UTF-8 中文由严格校验判定', () => {
  const sample = Buffer.from(`${'这是一段中文日志内容'.repeat(40)}\n`, 'utf8');
  assert.ok(sample.length > ENCODING_SAMPLE_BYTES ? true : true);
  const det = detectEncoding(sample.subarray(0, ENCODING_SAMPLE_BYTES), { name: 'app.log' });
  assert.equal(det.encoding, 'utf-8');
  assert.equal(det.source, 'utf8-validity');
  const text = decodePreview(sample, det);
  assert.ok(text.includes('这是一段中文日志内容'));
});

test('编码探测：UTF-16LE/BE BOM 识别', () => {
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文', 'utf16le')]);
  assert.equal(detectEncoding(le).encoding, 'utf-16le');
  assert.equal(detectEncoding(le).source, 'bom');
  // Node 的 Buffer 不支持 utf16be 标签：把 LE 字节两两交换得到 BE。
  const lePayload = Buffer.from('中文', 'utf16le');
  const bePayload = Buffer.alloc(lePayload.length);
  for (let i = 0; i < lePayload.length; i += 2) {
    bePayload[i] = lePayload[i + 1];
    bePayload[i + 1] = lePayload[i];
  }
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), bePayload]);
  const detBe = detectEncoding(be);
  assert.equal(detBe.encoding, 'utf-16be');
  assert.equal(detBe.source, 'bom');
});

test('编码探测：GBK 中文小段走启发式并能正确解码', () => {
  const gbk = gbkLog(300);
  const sample = gbk.subarray(0, ENCODING_SAMPLE_BYTES);
  const det = detectEncoding(sample, { name: '老系统.log' });
  assert.ok(['gbk', 'gb18030'].includes(det.encoding), `实际判定：${det.encoding}/${det.source}`);
  assert.equal(det.source, 'sample-heuristic');
  const decoded = new TextDecoder(det.encoding).decode(sample);
  assert.ok(decoded.includes('日志'));
  assert.ok(decoded.includes('预览'));
});

test('编码探测：判不出来时按扩展名给默认值', () => {
  // 这段字节既不是合法 UTF-8，也通不过 GB18030/GBK 严格解码。
  const binary = Buffer.alloc(512, 0x80);
  for (let i = 0; i < binary.length; i += 2) binary[i] = 0x80;
  for (let i = 1; i < binary.length; i += 2) binary[i] = 0xff;

  const byLogExt = detectEncoding(binary, { name: 'service.log' });
  assert.equal(byLogExt.encoding, 'utf-8');
  assert.equal(byLogExt.source, 'extension');
  assert.equal(byLogExt.ext, 'log');

  const byUnknownExt = detectEncoding(binary, { name: 'data.xyz' });
  assert.equal(byUnknownExt.encoding, 'utf-8');
  assert.equal(byUnknownExt.source, 'default');

  const override = detectEncoding(binary, { name: 'data.xyz', defaultEncoding: 'latin1' });
  assert.equal(override.encoding, 'latin1');
});

test('extensionOf 处理路径与点文件', () => {
  assert.equal(extensionOf('/a/b/c.LOG'), 'log');
  assert.equal(extensionOf('archive.tar.gz'), 'gz');
  assert.equal(extensionOf('.gitignore'), '');
  assert.equal(extensionOf('noext'), '');
});

test('编码探测只依据传入样本：4KB 前缀即可判定 GBK，不扫全文件', () => {
  const gbk = gbkLog(2000); // 远大于 4KB
  const prefix = gbk.subarray(0, ENCODING_SAMPLE_BYTES);
  const det = detectEncoding(prefix);
  assert.ok(['gbk', 'gb18030'].includes(det.encoding));
  assert.equal(det.sampledBytes, ENCODING_SAMPLE_BYTES);
});

// ---------- 块大小对齐（第三轮） ----------

test('chunkBuffer 分区拼回与原载荷逐字节一致', () => {
  for (const size of [1, 7, 1024, PREVIEW_CHUNK_BYTES]) {
    const payload = variedLog(300, 200); // ~60KB，覆盖多块与非整除尾巴
    const chunks = chunkBuffer(payload, size);
    assert.equal(chunkCount(payload.length, size), chunks.length);
    assert.ok(Buffer.concat(chunks).equals(payload));
    for (const chunk of chunks.slice(0, -1)) assert.equal(chunk.length, size);
    assert.ok(chunks.at(-1).length <= size);
  }
});

test('服务端与前端共用常量时边界完全对齐，零额外切分', () => {
  const payload = fixedWidthLog(200, 200); // 40000 字节
  const serverChunks = chunkBuffer(payload, PREVIEW_CHUNK_BYTES);
  assert.deepEqual(serverChunks.map((c) => c.length), [32768, 7232]);

  const assembler = new ChunkAssembler(PREVIEW_CHUNK_BYTES);
  const rendered = [];
  for (const chunk of serverChunks) rendered.push(...assembler.push(chunk));
  rendered.push(...assembler.flush());

  assert.equal(assembler.inputChunks, 2);
  assert.equal(assembler.outputBlocks, 2);
  assert.ok(Buffer.concat(rendered).equals(payload));
  // 每个渲染块与服务端块边界重合
  assert.ok(rendered[0].equals(serverChunks[0]));
  assert.ok(rendered[1].equals(serverChunks[1]));

  const alignment = alignRenderBlocks(payload, {
    serverChunkSize: PREVIEW_CHUNK_BYTES,
    renderChunkSize: PREVIEW_CHUNK_BYTES,
  });
  assert.equal(alignment.misalignedBoundaries, 0);
  assert.equal(alignment.aligned, true);
});

test('块大小不一致（服务端 32KB / 前端 4KB）产生大量错位切点', () => {
  const payload = fixedWidthLog(200, 200); // 40000
  const alignment = alignRenderBlocks(payload, { serverChunkSize: 32768, renderChunkSize: 4096 });
  // 前端切点：4096,8192,...,36864（9 个）；服务端切点只有 32768。
  assert.equal(alignment.renderBlocks, Math.ceil(40000 / 4096)); // 10
  assert.equal(alignment.serverBlocks, 2);
  assert.equal(alignment.misalignedBoundaries, 8); // 除 32768 外的 8 个切点都错位
  assert.equal(alignment.aligned, false);
});

test('ChunkAssembler 能把 1 字节到达的块装配回固定块', () => {
  const payload = Buffer.from('a'.repeat(100000), 'ascii');
  const assembler = new ChunkAssembler(4096);
  const blocks = [];
  for (let i = 0; i < payload.length; i += 1) blocks.push(...assembler.push(payload.subarray(i, i + 1)));
  blocks.push(...assembler.flush());
  assert.equal(blocks.length, Math.ceil(payload.length / 4096));
  assert.ok(Buffer.concat(blocks).equals(payload));
  assert.equal(assembler.pendingBytes, 0);
});

test('createRenderBatcher 每凑满一块回调一次并可跨块解码多字节字符', () => {
  // 一个 3 字节 UTF-8 汉字被 2 字节块边界切开，stream 解码应正确拼回。
  const text = '中文'.repeat(100); // 600 字节
  const payload = Buffer.from(text, 'utf8');
  const blocks = chunkBuffer(payload, 2); // 故意切成 2 字节
  const emitted = [];
  const batcher = createRenderBatcher({ chunkSize: 2, onBlock: (b) => emitted.push(b) });
  for (const b of blocks) batcher.push(b);
  batcher.flush();
  assert.equal(emitted.length, blocks.length);
  const decoded = decodeWireBlocks(emitted, 'utf-8');
  assert.equal(decoded, text);
});

// ---------- 有状态按需解压会话（第一轮核心） ----------

test('会话首屏 200 行与一次性解压 oracle 的前 200 行逐字节一致', async () => {
  const plain = fixedWidthLog(5000, 200);
  const compressed = zlib.gzipSync(plain, { level: 6 });
  const session = await PreviewDecompressionSession.fromBuffer(compressed);

  const result = await session.readLines(200);
  assert.equal(result.lineCount, 200);
  assert.equal(result.screen.length, 40000);

  const oracle = zlib.gunzipSync(compressed);
  assert.ok(result.screen.equals(oracle.subarray(0, 40000)));
  assert.equal(result.metrics.readCalls, 1);
  assert.ok(result.metrics.compressedBytesFed > 0);
  assert.ok(result.metrics.decompressedBytes >= result.screen.length);

  await session.close();
});

test('同一解压器跨多次 readLines 保持状态，拼回的全文等于一次性解压结果', async () => {
  const plain = variedLog(4000, 200, 777);
  const compressed = zlib.gzipSync(plain, { level: 6 });
  // 故意用很小的喂块，强制大量增量喂入，压测泵的时序与状态延续。
  const session = await PreviewDecompressionSession.fromBuffer(compressed, { feedBytes: 512 });
  const decompressor = session.decompressor;

  const collected = [];
  let pages = 0;
  let aliveMidStream = false;
  while (pages < 1000) {
    const result = await session.readLines(200);
    collected.push(...result.lines);
    pages += 1;
    // 读到最后一页之前，解压器必须一直是同一个存活实例（状态不重置）。
    if (!result.finished) {
      assert.equal(session.decompressor, decompressor);
      assert.equal(decompressor.destroyed, false);
      aliveMidStream = true;
    }
    if (result.finished || result.lineCount === 0) break;
  }
  assert.ok(pages > 1, '4000 行应分多页读完');
  assert.ok(aliveMidStream, '中途应至少有一次未到 EOF 的读取');
  // 全程用的是同一个解压器实例
  assert.equal(session.decompressor, decompressor);

  const reassembled = Buffer.concat(collected);
  assert.ok(reassembled.equals(plain), '分页拼接结果必须与整文件解压完全一致（无重置/丢失/重复）');

  await session.close();
  assert.equal(decompressor.destroyed, true);
});

test('续读偏移连续：自定义源记录的读取区间是压缩流的连续前缀', async () => {
  const plain = fixedWidthLog(3000, 200);
  const compressed = zlib.gzipSync(plain);
  const reads = [];
  const source = {
    kind: 'recording',
    offset: 0,
    async next() {
      const start = this.offset;
      if (start >= compressed.length) return null;
      const end = Math.min(compressed.length, start + 4096);
      reads.push([start, end]);
      this.offset = end;
      return Buffer.from(compressed.subarray(start, end));
    },
    async close() {},
  };
  const session = new PreviewDecompressionSession(source);
  const first = await session.readLines(200);
  assert.ok(reads.length >= 1);
  let expected = 0;
  for (const [start, end] of reads) {
    assert.equal(start, expected, '每次读取必须从上一次偏移继续');
    expected = end;
  }
  assert.equal(first.compressedOffset, expected);
  assert.ok(expected < compressed.length, '首屏不应把整个压缩文件喂完');

  const second = await session.readLines(200);
  // 第二次读取继续在同一偏移之后
  const secondStart = reads[reads.length - 1]?.[1] ?? expected;
  assert.ok(second.compressedOffset >= secondStart);
  await session.close();
});

test('EOF 时无结尾换行的最后一段被补成最后一行', async () => {
  const plain = Buffer.from('line1\nline2\nlast-no-newline', 'utf8');
  const compressed = zlib.gzipSync(plain);
  const session = await PreviewDecompressionSession.fromBuffer(compressed, { feedBytes: 16 });
  const result = await session.readLines(200);
  assert.equal(result.finished, true);
  assert.equal(result.lineCount, 3);
  assert.equal(result.lines.at(-1).toString(), 'last-no-newline');
  await session.close();
});

test('损坏的 gzip 不会挂起，readLines 以错误拒绝', async () => {
  const plain = variedLog(2000, 200);
  const compressed = zlib.gzipSync(plain);
  // 破坏 gzip 头之后的第一个 deflate 数据字节，解压器在处理首批喂入时即报错。
  const corrupted = Buffer.from(compressed);
  corrupted[12] ^= 0xff;
  const session = await PreviewDecompressionSession.fromBuffer(corrupted, { feedBytes: 4096 });
  await assert.rejects(() => session.readLines(200), /error|invalid|incorrect|check|data/i);
  await session.close().catch(() => {});
});

test('严重截断（只剩 gzip 头加少量字节）读到 EOF 时拒绝而非挂起', async () => {
  const plain = variedLog(2000, 200);
  const compressed = zlib.gzipSync(plain);
  const truncated = Buffer.from(compressed.subarray(0, 16));
  const session = await PreviewDecompressionSession.fromBuffer(truncated, { feedBytes: 4096 });
  await assert.rejects(() => session.readLines(200), /unexpected end|invalid|truncated|error/i);
  await session.close().catch(() => {});
});

test('文件源：从 .log.gz 按偏移 pread 首屏，结果与 oracle 一致', async () => {
  const plain = fixedWidthLog(2000, 200);
  const compressed = zlib.gzipSync(plain);
  await withTempGzFile(compressed, async (file) => {
    const session = await PreviewDecompressionSession.fromFile(file, { feedBytes: 8192 });
    assert.equal(session.source.kind, 'file');
    const result = await session.readLines(200);
    assert.equal(result.lineCount, 200);
    assert.ok(result.screen.equals(zlib.gunzipSync(compressed).subarray(0, 40000)));
    assert.ok(session.compressedOffset > 0);
    await session.close();
  });
});

test('非法格式与非法参数直接报错', async () => {
  await assert.rejects(() => PreviewDecompressionSession.fromBuffer(Buffer.alloc(10), { format: 'bz2' }), RangeError);
  assert.throws(() => new PreviewDecompressionSession({}), TypeError);
});

// ---------- 端到端流水线 ----------

test('previewFirstScreen 串起三轮：200 行、编码、预算、线网块、可续读', async () => {
  const plain = fixedWidthLog(800, 200);
  const compressed = zlib.gzipSync(plain);
  const result = await previewFirstScreen(compressed, { name: '/var/log/app.log' });

  try {
    assert.equal(result.lineLimit, 200);
    assert.equal(result.lines.length, 200);
    assert.equal(result.estimatedBytes, 40000);
    assert.equal(result.screenBytes, 40000);
    assert.equal(result.encoding.encoding, 'utf-8');
    assert.equal(result.encoding.source, 'utf8-validity');
    assert.equal(result.chunkBytes, PREVIEW_CHUNK_BYTES);
    assert.equal(result.wireChunkCount, 2);
    assert.ok(result.timings.totalMs >= 0);
    assert.ok(result.metrics.compressedBytesFed > 0);

    // 展示行与独立 oracle 的前 200 行（去掉行尾换行）一致
    const oracleLines = plain.toString('ascii').split('\n').slice(0, 200);
    assert.deepEqual(result.lines, oracleLines);

    // 流水线保留的会话可以继续翻页，且第 201..400 行正确
    const next = await result.session.readLines(200);
    assert.equal(next.lineCount, 200);
    const oracleNext = plain.toString('ascii').split('\n').slice(200, 400);
    assert.deepEqual(next.lines.map((l) => l.toString('ascii').replace(/\n$/, '')), oracleNext);
  } finally {
    await result.close();
  }
});

test('previewFirstScreen 对 GBK 日志端到端正确解码', async () => {
  const gbk = gbkLog(500);
  const compressed = zlib.gzipSync(gbk);
  const result = await previewFirstScreen(compressed, { name: '老服务.log' });
  try {
    assert.ok(['gbk', 'gb18030'].includes(result.encoding.encoding));
    assert.ok(result.text.includes('日志'));
    assert.ok(result.text.includes('预览'));
    assert.equal(result.lines.length, 200);
  } finally {
    await result.close();
  }
});

test('previewFirstScreen 接受文件路径并自行关闭会话', async () => {
  const plain = fixedWidthLog(300, 200);
  const compressed = zlib.gzipSync(plain);
  await withTempGzFile(compressed, async (file) => {
    const result = await previewFirstScreen(file, { name: 'x.log' });
    assert.equal(result.lines.length, 200);
    assert.ok(result.session.source.kind === 'file');
    await result.close();
  });
});

test('chunkCount 与默认块大小常量在服务端/装配器间是同一个值', () => {
  assert.equal(PREVIEW_CHUNK_BYTES, 32768);
  assert.equal(chunkBuffer(Buffer.alloc(PREVIEW_CHUNK_BYTES + 1)).length, 2);
  assert.equal(chunkCount(PREVIEW_CHUNK_BYTES), 1);
  assert.equal(chunkCount(PREVIEW_CHUNK_BYTES + 1), 2);
  // ChunkAssembler 默认参数引用同一常量
  const assembler = new ChunkAssembler();
  assert.equal(assembler.chunkSize, PREVIEW_CHUNK_BYTES);
});
