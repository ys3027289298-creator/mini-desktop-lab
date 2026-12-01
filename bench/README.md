# bench

三个可复现的量化结论脚本（只依赖 Node 内置模块与仓库内 src）：

```bash
node --test                      # 全部模块自检（含新增行为测试）

node bench/restore-sim.mjs 100000 20261202
# 两种恢复策略的落地比例 + 屏幕枚举 shuffle 确定性校验
# → artifacts/restore-sim.json

node bench/lifecycle-sim.mjs
# 三类引用计数粒度 vs 朴素主窗口退出 / 粗计数器 + 重复 close
# → artifacts/lifecycle-sim.json

BENCH_ROUNDS=3 taskset -c 2,3 node bench/channel-bench.mjs
# 命名管道/UDS vs TCP loopback vs POSIX FIFO 延迟基准
# → artifacts/channel-bench.json（可用 BENCH_OUT=/path.json 换输出）
```

所有脚本使用固定种子或重复轮次，数字会随机器负载有 ±20% 波动，
但结论比值（通道倍数、策略排序、0 确定性冲突）在多 seed / 多轮运行间稳定。
汇总报告见 `artifacts/report.md`。

注意：`channel-bench.mjs --fifo-server ...` 与 `--client ...` 是脚本内部子进程模式，
不要直接手工调用。
