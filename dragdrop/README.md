# dragdrop

`node --test` 跑自检。

- 入站工具：`src/dragdrop.mjs`（类型识别、路径规整、放置区判定、分批）
- 跨窗口/跨应用设计：[DESIGN.md](./DESIGN.md)
  - `src/transfer-policy.mjs`：主进程转交开销 T(S)=C+S/B 与句柄切换阈值 S*=C·B
  - `src/format-negotiation.mjs`：多格式协商，分数=目标接受度×信息保真度，选择确定可重放
  - `src/staging.mjs`：复制/移动语义，暂存副本保证桌面「移动」不会移走原文件
  - `src/strategy.mjs`：三种实现的成功率/实现量排序与运行时路由
  - `bench/ipc-bench.mjs`：IPC 固定开销与带宽标定（`node bench/ipc-bench.mjs`）
