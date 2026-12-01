# bench

可复现的量化/攻击实验脚本（只依赖 Node 内置模块与仓库内 `src`）：

```bash
node --test                                  # 全部模块自检（243 用例）

node bench/sandbox-security-bench.mjs 1500
# 沙箱路径授权三漏洞对照实验：
#   A 软链绕过（复刻修复前字符串前缀检查 vs realpath 加固，含真实 /etc 读取）
#   B 大小写语义（本地卷探针 + /mnt/c DrvFs 上 Data/data 同 inode 实证）
#   C TOCTOU 确定性交错攻击 + race-swapper.worker.mjs 并发换链压力
#   D 风险门确定性与 P×impact 决策表
# → artifacts/sandbox-security.json（BENCH_OUT=/path.json 可换输出）
```

竞态压力的关键结论是不变量而非概率：fd 方案在数万次并发换链中
**secret 读取次数恒为 0**（打开即复核 fd 真实身份，越界 fd 被关闭）；
旧「检查 + 按路径打开」流程在同样压力下约 17–19% 的读取命中 root 外 secret。
旧流程的泄密率随调度波动，fd 方案的 0 逃逸跨轮次稳定。
