# preview 首屏性能优化：三轮火焰图驱动的改造

任务反馈里的现象：文件预览的剖析图上有一块很厚的平顶，占总耗时 42%，
函数名是一个解压调用。第一屏只显示前 200 行，旧路径却把整个压缩文件一次解开
（300MB 日志为看 200 行解了 300MB）。三轮改造后总耗时从 1.2s 降到 40ms，
每一轮都是在火焰图上找当前最高的那块平顶——平顶意味着重复劳动，
在图上比读代码好找得多。

本文记录在 `mini-desktop-lab` 的 Node.js 预览模块里对这条流水线的落地：
三个可独立测试的模块、28 个新自检用例、一个可运行 demo 和一份可复现的
300MB 基准数据（[`bench/preview-baseline.json`](./bench/preview-baseline.json)）。
所有数字都由 `node preview/bench/preview-bench.mjs` 在本机实测产生，
文档与 JSON 同源；反馈叙述里的原始环境数字单独标注为 `storyFigures`，不冒充本机实测。

## 0. 剖析方法

每轮只做一件事：在火焰图上取当前最宽的平顶，确认它对应的「重复劳动」，
消掉它，再重新剖析。三轮的瓶颈依次是：

1. **整文件解压**（42% 平顶）→ 按需、有状态解压；
2. **全文件编码探测**（瓶颈转移后的第二块厚平顶）→ 分段探测 + 扩展名默认；
3. **服务端块与前端渲染块不一致**导致的额外切分 → 共用同一个块大小常量。

## 1. 第一轮：按需解压，状态跨读保留

### 旧实现的浪费

首屏需要的字节数可以先估出来：

```
neededBytes = lineCount × avgBytesPerLine = 200 × 200 = 40000 B（约 40KB）
```

旧路径调用一次 `gunzipSync(整个 .gz)`，解压产出是整个明文。
在基准夹具上（300,000,133 B 明文 / 1,466,948 行 / gzip 后 84,631,302 B）：

| 指标（5 次） | 中位数 | 最小 | 均值 |
| --- | ---: | ---: | ---: |
| `zlib.gunzipSync` 整文件 | 1850.116 ms | 1659.195 ms | 2373.607 ms |

解压产出与原文件逐字节一致（`fullGunzipEqualsPlain: true`），但其中只有前 40KB
服务于首屏。

### 实现（`src/decompress.mjs`）

- `estimatePreviewBytes(lineCount, avgBytesPerLine=200)` 给出字节预算；
  `takeFirstLines(buffer, 200)` 按 `\n` 精确切出前 200 个完整行，
  返回 `screen`（止于第 200 个换行）、行数、消费字节与剩余缓冲。
- `PreviewDecompressionSession` 在整个预览会话期间**只创建一个**
  `zlib.createGunzip()` 实例。多次 `readLines(200)` 复用它，
  内部 inflate 状态从不重置；输出缓冲里已消费的前缀被移走，
  解压器块量子带来的超前输出留给下一次。
- 压缩源是带游标的适配器：`createBufferSource`（内存切片）与
  `createFileSource`（`fs.handle.read(buf, 0, n, offset)` 带位置 pread）。
  每次 `next()` 从上一次的 `offset` 继续；会话暴露
  `compressedOffset` / `decodedOffset`。
- 喂块大小 `COMPRESSED_READ_BYTES = 8 KiB`：真实日志压缩比约 3~6 倍，
  一块约产出 24~48KB 明文，与 40KB 预算同量级，行计数检查能及时停住。
  这是**解压喂入层**的块；第三轮的 32KiB 是**线网/渲染层**的块，两者刻意分开。
- 泵的时序是确定性的：`write(chunk, cb)` 等 transform 处理完成，
  出错时与 stream `error` 事件竞速；源读完后显式 `await once(decompressor, 'end')`
  刷尾部（gzip 校验也在此时发生），不依赖固定延时。

### 实测（11 次新会话，中位数）

| 指标 | 数值 |
| --- | ---: |
| `readLines(200)` 耗时 | **1.694 ms**（min 1.347 / mean 2.062） |
| 首屏 `screen` | 40,899 B / 200 行（预算 40,000 B，实际行均长约 204.5 B） |
| 喂入压缩字节 | **16,384 B（2 个 8KiB 块）= 压缩文件的 0.0194%** |
| 解压器累计产出 | 54,792 B = 明文的 **0.0183%** |
| 与整文件解压前 200 行一致 | `partialScreenEqualsFullFirst200: true` |

时间上，同一份 300MB 夹具的整文件解压中位数是 1850 ms，首屏按需读取是 1.7 ms 量级；
工作量（字节）从 300MB 降到 55KB 产出 / 16KB 喂入。

### 正确性怎么保证（`test/pipeline.test.mjs`）

不是只断言「函数不报错」，而是用一次性解压当独立 oracle：

- 5000 行固定宽度夹具：首屏 200 行与 `zlib.gunzipSync` 的前 40000 字节逐字节相等；
- 4000 行随机内容夹具、`feedBytes=512` 强制大量小喂块：分页读完全部行后
  `Buffer.concat(所有行)` 与整文件明文**逐字节相等**（证明无重置、无丢失、无重复），
  且中途 `session.decompressor` 始终是同一实例、未销毁；
- 自定义记录源断言每次读取区间是压缩流的**连续前缀**（`[start,end]` 首尾相接）；
- 文件源走临时 `.log.gz` 的 pread 路径做同样的 oracle 对照；
- EOF 无结尾换行的残余段补成最后一行；损坏 gzip 头 / 严重截断都以 rejected 结束、不挂起。

## 2. 第二轮：编码探测分段，判不出走扩展名默认

第一轮消掉后，火焰图上冒出第二块厚平顶：字符编码探测为了定编码扫全文件。
改造在 `src/encoding.mjs`，探测只吃调用方传入的开头一小段
（`ENCODING_SAMPLE_BYTES = 4096`，由流水线从首屏前缀切出），判定分级：

1. **BOM 精确判定**：UTF-8（`EF BB BF`）、UTF-16LE（`FF FE`）、UTF-16BE（`FE FF`）；
2. **严格 UTF-8 校验**：`TextDecoder('utf-8', { fatal: true })`，
   样本切点可能切断多字节字符，尾部最多回退 3 字节找最长合法前缀；
3. **老中文编码启发式**：对 GB18030 / GBK / Big5 做严格解码，
   要求足量汉字且可读字符占比 > 0.9 才采信（中文 Windows 老日志的兜底）；
4. **扩展名默认**：仍判不出时查 `DEFAULT_ENCODING_BY_EXT`
   （txt/log/md/json/csv/各类源码与配置 → `utf-8`），
   未知扩展名最终回退 `utf-8`，也可用 `defaultEncoding` 覆盖。

反馈里「判不出来按扩展名给默认值，这个默认值在多数情况下是对的」对应的正是第 4 级：
现代日志与文本产物几乎都是 UTF-8，而 BOM/严格校验能覆盖绝大多数明确情况，
启发式再兜住无 BOM 的 GBK 日志。

实测（同一 300MB UTF-8 夹具）：

| 探测方式 | 扫描字节 | 耗时（中位数/单次） |
| --- | ---: | ---: |
| 旧：全文件严格 UTF-8 扫描 ×5 | 300,000,133 B | **396.702 ms**（min 276.604） |
| 新：4KB 样本探测（2000 次均值） | 4,096 B | **0.01271 ms/次** |

扫描量减少 99.9986%；端到端流水线里探测阶段中位数 0.042 ms。
测试用手工核对过的 GBK 字节表（如「日志」=`C8 D5 D6 BE`）构造 300/2000 行 GBK 日志，
断言探测落到 `gbk`/`gb18030`、`source='sample-heuristic'`，且解码结果包含原文；
另用既非合法 UTF-8 也通不过 GB 严格解码的二进制样本断言扩展名/默认回退路径。

## 3. 第三轮：服务端与前端块大小一致

服务端流式返回、前端按块渲染。两边块大小不一致时，前端会把服务端块再切开/重组，
多切几次。根因是两个模块各写各的常量。改造在 `src/chunking.mjs`：

- 全仓只有一个块大小常量 `PREVIEW_CHUNK_BYTES = 32 * 1024`，
  服务端 `chunkBuffer()` 的默认参数、前端 `ChunkAssembler` /
  `createRenderBatcher()` 的默认参数都引用它；
- 服务端把首屏字节切成固定块（最后一块可短），前端装配器把任意到达的线网块
  重新拼成固定渲染块，凑满一块回调一次渲染；
- `alignRenderBlocks()` 量化两种几何的切点重合：
  `misalignedBoundaries` = 前端渲染切点中不落在服务端切点上的数量，
  即错配时额外切开的位置。

首屏 40,899 B 的实测：

| 几何 | 块数 | 错位切点 | 结论 |
| --- | ---: | ---: | --- |
| 服务端 32KiB / 前端 32KiB（共用常量） | 2（32768 + 8131） | **0** | 边界完全重合，装配往返逐字节一致 |
| 服务端 32KiB / 前端 4KiB（错配示例） | 前端 10 块 | **8** | 除 32768 外的 8 个切点全部要额外切 |

`decodeWireBlocks()` 用 `TextDecoder(..., { stream: true })` 跨块解码，
测试把中文 UTF-8 按 2 字节切块（刻意切断多字节字符），断言拼回文本与原文一致。

## 4. 三轮总览：本机实测 vs 反馈叙述的原始数字

`preview/bench/preview-bench.mjs` 在 WSL2 Ubuntu 24.04、Node v18.19.1、
16 核 / 21GB 机器上，对上述 300MB 夹具跑的中位数（11 次端到端）：

| 口径 | 旧路径（整解压 + 全扫描 + 取前 200 行） | 三轮优化后 `previewFirstScreen` |
| --- | ---: | ---: |
| 总耗时中位数 | **2247.921 ms** | **1.743 ms**（min 1.483） |
| 其中整解压 / 按需读取 | 1850.116 ms | 1.221 ms（端到端内） |
| 其中编码探测 | 396.702 ms 全文件 | 0.042 ms（4KB 样本） |
| 加速比 | — | **约 1290×**（中位数之比 1289.69） |

反馈叙述里的数字（`storyFigures`，来自原剖析环境，含 IPC、服务端流式、
前端 DOM 渲染等本仓库 Node 流水线之外的开销）是：解压平顶占比 **42% → 3%**，
总耗时 **1.2s → 40ms**。两组数字方向完全一致、量级互相印证：

- 本机隔离流水线里，旧路径的解压占比是 82.3%（2248ms 中 1850ms），
  与叙述的「42%、最大那块」是同一个平顶，只是隔离测量去掉了产品其它阶段；
- 第一轮把解压的**数据量**压到 0.018%、绝对耗时压到 ~1ms 后，
  在完整产品里省下的预算让流式传输与渲染成为新的计时主体，
  解压块在火焰图上的占比随之降到叙述中的 ~3%，端到端落到 ~40ms；
- 本基准只测 Node 预览流水线（不含前端/IPC/网络），所以优化后总计 ~1.7ms，
  此时残余的有界解压仍是该小总数里最大的子项（约 70%）——
  这是测量范围造成的占比现象，不是剩余瓶颈：它只处理 0.018% 的数据、耗时约 1ms。

基准计时有波动（整解压 5 次的均值受 300MB 分配/GC 影响明显，JSON 同时保留
min/median/mean）；结构性指标（字节数、块数、错位切点、oracle 一致性）是确定性的，
任何机器重跑都应得到相同结论。

## 5. 测试与复现

```bash
node --test                       # 全仓：719 例全部通过（基线 691 + preview 新增 28）
node --test preview/test/         # preview：基线 10 例不变 + pipeline 28 例
node preview/demo-preview.mjs     # 小夹具演示三轮机制与逐行 oracle
node preview/bench/preview-bench.mjs
                                  # 300MB 基准，重写 bench/preview-baseline.json
PREVIEW_BENCH_PLAIN_BYTES=2000000 PREVIEW_BENCH_ITER=3 node preview/bench/preview-bench.mjs
                                  # 快速冒烟
```

新增/修改文件：

- `preview/src/decompress.mjs`、`preview/src/encoding.mjs`、`preview/src/chunking.mjs`、
  `preview/src/pipeline.mjs`（新增；`src/preview.mjs` 基线四个导出与行为未动）；
- `preview/test/pipeline.test.mjs`（新增 28 例）；
- `preview/demo-preview.mjs`、`preview/bench/preview-bench.mjs`、
  `preview/bench/preview-baseline.json`（新增）；
- `preview/README.md`（模块地图与命令）、`preview/PERF.md`（本文）。

零外部依赖：只用 Node 内置 `node:zlib`、`node:fs/promises`、`node:stream`
与全 ICU 构建自带的 `TextDecoder`（支持 utf-8/utf-16/gbk/gb18030/big5）。

## 6. 边界与取舍

- **行边界编码假设**：会话按字节 `0x0A` 找换行，这对 UTF-8、GBK、GB18030、Big5
  都成立（这些编码的多字节尾字节不会是 `0x0A`），覆盖日志的现实编码；
  UTF-16 已在探测层识别 BOM 并能解码，但端到端的「按字符切 200 行」未接入会话
  （UTF-16 日志极少见，且需要先解码再计数）；扩展点是在 `previewFirstScreen`
  对 `utf-16*` 走解码后切行。
- **输出量子超调**：一次喂块内解压器可能产出比 200 行更多的字节
  （实测 40KB 屏幕对应 55KB 累计产出），超出部分保留在会话缓冲供下次读取，
  不丢弃、不重置；基准按 `decompressedBytesProduced` 如实记录上界。
- **页缓存**：基准的 11 次读取命中 OS 页缓存，衡量的是解压/探测/分块的 CPU 路径；
  冷盘首次 pread 会加回磁盘 IO，但每次只读 ~16KB 压缩字节，与旧路径读 84MB 压缩文件
  （并解压 300MB）不在一个量级。
- **为何不直接 `gunzipSync` 截前 N 字节**：同步一次性解压必须先拿到完整输出，
  无法在中途停止；状态化流会话是唯一能「解够就停、下次继续」的零依赖形态。
