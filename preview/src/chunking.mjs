// preview/src/chunking.mjs
//
// 第三轮优化：服务端流式返回与前端按块渲染必须使用同一个块大小。
// 这个常量只在这里定义一次，服务端分块和前端装配都从这里 import；
// 两边大小不一致时，前端会把服务端的块再切开/重组，火焰图上多出一串小块。

// 32 KiB：首屏 200 行约 40KB，大约两个块；对日志流的系统调用与渲染批处理都友好。
export const PREVIEW_CHUNK_BYTES = 32 * 1024;

export function assertPositiveInteger(value, name = 'size') {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} 必须是正整数，收到 ${String(value)}`);
  }
}

export function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  throw new TypeError('toBuffer 只接受 Buffer / Uint8Array / string');
}

// 服务端：把预览载荷切成固定大小的线网块，最后一块可以更短。
// 返回的是共享底层内存的视图，不会复制整份载荷。
export function chunkBuffer(input, chunkSize = PREVIEW_CHUNK_BYTES) {
  assertPositiveInteger(chunkSize, 'chunkSize');
  const buf = toBuffer(input);
  const chunks = [];
  for (let offset = 0; offset < buf.length; offset += chunkSize) {
    chunks.push(buf.subarray(offset, Math.min(buf.length, offset + chunkSize)));
  }
  return chunks;
}

export function chunkCount(byteLength, chunkSize = PREVIEW_CHUNK_BYTES) {
  assertPositiveInteger(chunkSize, 'chunkSize');
  return Math.max(0, Math.ceil(byteLength / chunkSize));
}

// 前端：线网块到达时大小、顺序都不受控，装配器把它们重新拼成固定大小的渲染块。
// 服务端与前端都用 PREVIEW_CHUNK_BYTES 时，每个到达块的边界与渲染块边界重合，
// push 进去的一块恰好产出一个渲染块，没有额外切分。
export class ChunkAssembler {
  constructor(chunkSize = PREVIEW_CHUNK_BYTES) {
    assertPositiveInteger(chunkSize, 'chunkSize');
    this.chunkSize = chunkSize;
    this._pending = Buffer.alloc(0);
    this.inputChunks = 0; // 收到的线网块数
    this.outputBlocks = 0; // 已产出的完整渲染块数
    this.bytesIn = 0;
    this.bytesOut = 0;
  }

  push(chunk) {
    const buf = toBuffer(chunk);
    this.inputChunks += 1;
    this.bytesIn += buf.length;
    this._pending = this._pending.length === 0 ? buf : Buffer.concat([this._pending, buf]);

    const blocks = [];
    while (this._pending.length >= this.chunkSize) {
      const block = this._pending.subarray(0, this.chunkSize);
      this._pending = this._pending.subarray(this.chunkSize);
      this.outputBlocks += 1;
      this.bytesOut += block.length;
      blocks.push(block);
    }
    return blocks;
  }

  // 流结束时交出不足一个块的尾巴。
  flush() {
    if (this._pending.length === 0) return [];
    const tail = this._pending;
    this._pending = Buffer.alloc(0);
    this.outputBlocks += 1;
    this.bytesOut += tail.length;
    return [tail];
  }

  get pendingBytes() {
    return this._pending.length;
  }
}

// 前端渲染批处理：每凑满一个块就把块交给 onBlock（对应一次按块渲染提交）。
export function createRenderBatcher({ chunkSize = PREVIEW_CHUNK_BYTES, onBlock } = {}) {
  const assembler = new ChunkAssembler(chunkSize);
  return {
    assembler,
    push(chunk) {
      for (const block of assembler.push(chunk)) onBlock?.(block);
    },
    flush() {
      const tails = assembler.flush();
      for (const block of tails) onBlock?.(block);
      return tails;
    },
  };
}

// 对照模拟：同一份载荷在「服务端块大小 / 前端渲染块大小」两种几何下的切点重合情况。
// misalignedBoundaries 是前端渲染切点中不落在服务端切点上的数量——
// 块大小不一致时，这些位置就是前端额外切开/重组的地方。
export function alignRenderBlocks(payload, {
  serverChunkSize = PREVIEW_CHUNK_BYTES,
  renderChunkSize = PREVIEW_CHUNK_BYTES,
} = {}) {
  assertPositiveInteger(serverChunkSize, 'serverChunkSize');
  assertPositiveInteger(renderChunkSize, 'renderChunkSize');
  const buf = toBuffer(payload);

  const serverChunks = chunkBuffer(buf, serverChunkSize);
  const renderChunks = chunkBuffer(buf, renderChunkSize);

  const serverBoundaries = new Set();
  let offset = 0;
  for (const chunk of serverChunks.slice(0, -1)) {
    offset += chunk.length;
    serverBoundaries.add(offset);
  }

  const renderBoundaries = [];
  offset = 0;
  for (const chunk of renderChunks.slice(0, -1)) {
    offset += chunk.length;
    renderBoundaries.push(offset);
  }

  const misalignedBoundaries = renderBoundaries.filter((boundary) => !serverBoundaries.has(boundary)).length;

  return {
    serverChunkSize,
    renderChunkSize,
    serverBlocks: serverChunks.length,
    renderBlocks: renderChunks.length,
    serverBoundaries: [...serverBoundaries],
    renderBoundaries,
    misalignedBoundaries,
    // 只有两边用同一个常量才完全对齐；倍数关系只保证切点重合，仍有合并/拆块开销。
    aligned: serverChunkSize === renderChunkSize && misalignedBoundaries === 0,
  };
}
