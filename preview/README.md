# preview

文件预览模块：类型识别、可预览判定、降级、标题，以及首屏性能优化流水线
（按需解压 → 分段编码探测 → 服务端/前端块对齐）。

## 自检

```bash
node --test            # 全仓自检（preview 基线 10 例 + pipeline 28 例）
node --test preview/   # 只跑 preview 模块
```

## 模块

| 文件 | 职责 |
| --- | --- |
| `src/preview.mjs` | 基线能力：`kind` / `canPreview` / `fallback` / `title`（行为保持不变，`test/preview.test.mjs` 10 例） |
| `src/decompress.mjs` | 第一轮：`estimatePreviewBytes` 预算、`takeFirstLines` 行切分、`PreviewDecompressionSession` 有状态按需解压（一个解压器实例跨读保持状态，按压缩偏移续读），支持 Buffer 源与文件 pread 源（gzip/deflate/raw） |
| `src/encoding.mjs` | 第二轮：`detectEncoding` 分段探测（BOM → 严格 UTF-8 → GB18030/GBK/Big5 启发式 → 扩展名默认），`decodePreview` |
| `src/chunking.mjs` | 第三轮：唯一的共享块大小 `PREVIEW_CHUNK_BYTES`（32KiB）、服务端 `chunkBuffer`、前端 `ChunkAssembler` / `createRenderBatcher`、`alignRenderBlocks` 切点对齐对照 |
| `src/pipeline.mjs` | 桶导出 + `previewFirstScreen()` 编排三轮，返回 200 行、编码结论、线网块、分阶段耗时与解压指标；返回的 `session` 可继续 `readLines()` 翻页 |

## 演示与基准

```bash
node preview/demo-preview.mjs          # 小夹具，秒级演示三轮机制与正确性对照
node preview/bench/preview-bench.mjs   # 生成 300MB 级日志做量化对照，写 bench/preview-baseline.json
```

基准可用环境变量调整规模：`PREVIEW_BENCH_PLAIN_BYTES`（默认 300_000_000）、
`PREVIEW_BENCH_ITER`（默认 11）、`PREVIEW_BENCH_DIR`（默认 `os.tmpdir()/preview-bench`）。

设计取舍、火焰图定位方法与实测数据见 [`PERF.md`](./PERF.md)；
量化结果见 [`bench/preview-baseline.json`](./bench/preview-baseline.json)。
