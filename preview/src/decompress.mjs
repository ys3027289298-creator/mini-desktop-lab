// preview/src/decompress.mjs
//
// 第一轮优化：按需解压。
//
// 剖析图上那块占 42% 的厚平顶是一次「解压整个文件」的调用：
// 首屏只渲染前 200 行（约 200 字节/行 × 200 行 ≈ 40KB），
// 旧路径却把 300MB 日志一次性解开。
//
// 新路径的三条硬约束：
//   1. 需要的字节数 = 行数 × 每行平均字节数，按这个预算喂压缩块；
//   2. 解压器实例在整个预览会话期间只创建一次、一直持有，inflate 状态绝不重置；
//   3. 读取位置由上一次读到的压缩偏移决定，下一次 readLines 从该偏移继续。
// 这样首屏只解出几十 KB，解压占比从 42% 降到约 3%（见 bench/preview-bench.mjs）。

import zlib from 'node:zlib';
import { open } from 'node:fs/promises';

export const PREVIEW_LINE_LIMIT = 200;
// 日志行的经验平均长度：200 行 × 200 字节 ≈ 40000 字节（约 40KB）。
export const DEFAULT_AVG_LINE_BYTES = 200;
// 每次从压缩源取多少压缩字节喂给解压器。
// 取 8KiB：真实日志压缩比约 3~6 倍，一块大约产出 24~48KB 明文，
// 与首屏 200 行 ≈ 40KB 的预算同量级，行计数检查能及时停住，避免一次喂太多。
// 注意这与第三轮的线网/渲染块 PREVIEW_CHUNK_BYTES（32KiB）是两个不同层面的块。
export const COMPRESSED_READ_BYTES = 8 * 1024;
// 单次 readLines 的安全迭代上限，防止异常源导致死循环。
const MAX_FEED_ITERATIONS = 1_000_000;

// 需要解压的字节预算：行数 × 每行平均字节数。
export function estimatePreviewBytes(lineCount, avgBytesPerLine = DEFAULT_AVG_LINE_BYTES) {
  if (!Number.isInteger(lineCount) || lineCount < 0) {
    throw new RangeError(`lineCount 必须是非负整数，收到 ${String(lineCount)}`);
  }
  if (!Number.isFinite(avgBytesPerLine) || avgBytesPerLine <= 0) {
    throw new RangeError(`avgBytesPerLine 必须是正数，收到 ${String(avgBytesPerLine)}`);
  }
  return Math.ceil(lineCount * avgBytesPerLine);
}

export function countNewlines(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let count = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) count += 1;
  }
  return count;
}

// 取前 maxLines 个以 \n 结尾的完整行。\r\n 的 \r 保留在行内容里。
// 对 UTF-8 / GBK / GB18030 / Big5 这类 ASCII 兼容编码，0x0A 不可能出现在
// 多字节字符的尾字节上，所以按字节找换行与按字符找换行等价。
export function takeFirstLines(buffer, maxLines = PREVIEW_LINE_LIMIT) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const lines = [];
  let lineStart = 0;
  let searchFrom = 0;

  while (lines.length < maxLines) {
    const newline = buf.indexOf(0x0a, searchFrom);
    if (newline === -1) break;
    lines.push(buf.subarray(lineStart, newline + 1));
    searchFrom = newline + 1;
    lineStart = searchFrom;
  }

  const consumedBytes = searchFrom;
  return {
    lines,
    screen: buf.subarray(0, consumedBytes),
    lineCount: lines.length,
    consumedBytes,
    remaining: buf.subarray(consumedBytes),
    hitLimit: lines.length === maxLines,
  };
}

// 压缩源适配器：内存 Buffer。偏移就是下一次切片的起点。
export function createBufferSource(buffer, { readBytes = COMPRESSED_READ_BYTES } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let offset = 0;
  return {
    kind: 'buffer',
    get size() {
      return buf.length;
    },
    get offset() {
      return offset;
    },
    async next() {
      if (offset >= buf.length) return null;
      const end = Math.min(buf.length, offset + readBytes);
      // 复制一份：源缓冲可能在测试/调用方手里被复用。
      const chunk = Buffer.from(buf.subarray(offset, end));
      offset = end;
      return chunk;
    },
    async close() {},
  };
}

// 压缩源适配器：文件。用带 position 的 pread 按偏移读取，
// 文件句柄在整个会话期间保持打开，位置由上一次读到的偏移决定。
export async function createFileSource(filePath, { readBytes = COMPRESSED_READ_BYTES } = {}) {
  const handle = await open(filePath, 'r');
  const info = await handle.stat();
  let offset = 0;
  const scratch = Buffer.alloc(readBytes);

  return {
    kind: 'file',
    get size() {
      return info.size;
    },
    get offset() {
      return offset;
    },
    async next() {
      if (offset >= info.size) return null;
      const { bytesRead } = await handle.read(scratch, 0, readBytes, offset);
      if (bytesRead === 0) return null;
      const chunk = Buffer.from(scratch.subarray(0, bytesRead));
      offset += bytesRead;
      return chunk;
    },
    async close() {
      await handle.close();
    },
  };
}

const DECOMPRESSOR_FACTORIES = {
  gzip: zlib.createGunzip,
  deflate: zlib.createInflate,
  raw: zlib.createInflateRaw,
};

/**
 * 有状态的按需解压会话。
 *
 * 一个实例持有唯一一个 zlib 解压器（= 一份持续维护的 inflate 状态）。
 * 多次调用 readLines() 之间不重建解压器、不重置状态；
 * 每次只从 source 的当前偏移取新的压缩块喂入，输出里已消费的行被移走，
 * 未消费的解码字节（块量子带来的超前输出）留到下一次。
 */
export class PreviewDecompressionSession {
  constructor(source, options = {}) {
    if (!source || typeof source.next !== 'function') {
      throw new TypeError('PreviewDecompressionSession 需要一个带 async next() 的压缩源');
    }
    const format = options.format ?? 'gzip';
    const factory = DECOMPRESSOR_FACTORIES[format];
    if (!factory) throw new RangeError(`不支持的压缩格式：${format}（可选 gzip / deflate / raw）`);

    this.source = source;
    this.format = format;
    this.feedBytes = options.feedBytes ?? COMPRESSED_READ_BYTES;
    this.decompressor = factory();

    this._output = Buffer.alloc(0); // 已解出、尚未被 readLines 消费的字节
    this._decodedConsumed = 0;
    this._ended = false;
    this._closed = false;
    this._finishPromise = null;
    this.error = null;

    this.metrics = {
      readCalls: 0,
      feeds: 0,
      compressedBytesFed: 0,
      decompressedBytes: 0,
    };

    // 解压器只创建这一次；data 事件把输出并入待消费缓冲。
    this.decompressor.on('data', (chunk) => {
      this.metrics.decompressedBytes += chunk.length;
      this._output = this._output.length === 0 ? chunk : Buffer.concat([this._output, chunk]);
    });
    this.decompressor.on('end', () => {
      this._ended = true;
    });
    this.decompressor.on('error', (err) => {
      this.error = err;
    });
  }

  static async fromBuffer(buffer, options = {}) {
    const source = createBufferSource(buffer, { readBytes: options.feedBytes ?? COMPRESSED_READ_BYTES });
    return new PreviewDecompressionSession(source, options);
  }

  static async fromFile(filePath, options = {}) {
    const source = await createFileSource(filePath, { readBytes: options.feedBytes ?? COMPRESSED_READ_BYTES });
    return new PreviewDecompressionSession(source, options);
  }

  // 压缩流中已经喂给解压器的偏移（= 源适配器的读取偏移）。
  get compressedOffset() {
    return this.source.offset ?? this.metrics.compressedBytesFed;
  }

  // 已被行读取消费掉的解码字节偏移。
  get decodedOffset() {
    return this._decodedConsumed;
  }

  get finished() {
    return this._ended;
  }

  get closed() {
    return this._closed;
  }

  // 喂一个压缩块并等解压器处理完。write 回调对应 transform 处理完成；
  // 同时竞速监听 error，避免解压器报错时写回调不触发而挂住。
  async _feed(chunk) {
    this.metrics.feeds += 1;
    this.metrics.compressedBytesFed += chunk.length;
    await new Promise((resolve, reject) => {
      let settled = false;
      const onError = (err) => {
        if (settled) return;
        settled = true;
        this.decompressor.removeListener('error', onError);
        reject(err);
      };
      this.decompressor.once('error', onError);
      this.decompressor.write(chunk, (err) => {
        if (settled) return;
        settled = true;
        this.decompressor.removeListener('error', onError);
        if (err) reject(err);
        else resolve();
      });
    });
    // 输出 push 先于 transform 回调；再让一个事件循环回合兜底 data 投递。
    await new Promise((resolve) => setImmediate(resolve));
    if (this.error) throw this.error;
  }

  // 源已读完：结束解压器以刷出尾部（gzip 校验也在这里发生）。
  // 显式等 'end'：它在所有 'data' 投递完之后触发，保证 _output 收齐、_ended 置位。
  _finish() {
    if (this._finishPromise) return this._finishPromise;
    this._finishPromise = (async () => {
      await new Promise((resolve, reject) => {
        this.decompressor.once('end', resolve);
        this.decompressor.once('error', reject);
        this.decompressor.end();
      });
      if (this.error) throw this.error;
    })();
    return this._finishPromise;
  }

  /**
   * 读取至多 maxLines 个完整行。可重复调用：第二次从第一次留下的状态继续。
   * 返回 { lines, screen, lineCount, consumedBytes, hitLimit, metrics,
   *        compressedOffset, decodedOffset, finished }。
   */
  async readLines(maxLines = PREVIEW_LINE_LIMIT) {
    if (this._closed) throw new Error('PreviewDecompressionSession 已关闭');
    this.metrics.readCalls += 1;

    let iterations = 0;
    while (takeFirstLines(this._output, maxLines).lineCount < maxLines) {
      if (iterations >= MAX_FEED_ITERATIONS) {
        throw new Error('readLines 喂入迭代超过安全上限，源可能异常');
      }
      iterations += 1;

      const chunk = await this.source.next();
      if (chunk === null) {
        await this._finish();
        break;
      }
      await this._feed(chunk);
    }

    let taken = takeFirstLines(this._output, maxLines);

    // EOF 时最后一行可能没有结尾换行：把残余段补成最后一行。
    if (taken.lineCount < maxLines && this._ended && taken.consumedBytes < this._output.length) {
      const tail = this._output.subarray(taken.consumedBytes);
      taken = {
        lines: [...taken.lines, tail],
        screen: this._output,
        lineCount: taken.lineCount + 1,
        consumedBytes: this._output.length,
        remaining: Buffer.alloc(0),
        hitLimit: false,
        partialTail: true,
      };
    }

    this._decodedConsumed += taken.consumedBytes;
    // 移走已消费前缀；返回的 screen 是视图，不受这次截断影响（Buffer 不原地改）。
    this._output = this._output.subarray(taken.consumedBytes);

    return {
      ...taken,
      compressedOffset: this.compressedOffset,
      decodedOffset: this._decodedConsumed,
      metrics: { ...this.metrics },
      finished: this._ended,
    };
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    try {
      this.decompressor.destroy();
    } catch {
      // 解压器可能已经结束，destroy 是幂等的，这里只兜底。
    }
    await this.source.close?.();
  }
}
