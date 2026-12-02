# bench / 日志诊断三结论校准脚本

```bash
node bench/logging-diagnostics-sim.mjs
```

零依赖、固定种子、不访问网络。脚本在系统临时目录建隔离工作区，跑完自动清理；
证据 JSON 写到仓库 `artifacts/logging-*.json`。任何硬性不变量失败会以退出码 1 结束。

| 脚本段 | 产出 | 验证的结论 |
|---|---|---|
| 0 路径策略 | `artifacts/logging-paths.json` | 日志落盘到每用户数据目录 `<userData>/logs`（Win `%APPDATA%`、macOS `~/Library/Application Support`、Linux `$XDG_DATA_HOME`/`~/.local/share`），失败降级 temp 并显式上报 |
| 1 重放确定性 | `artifacts/logging-replay.json` | 同一固定脚本跑两遍：事件数、每文件行数/字节、内容哈希全部一致 |
| 2 轮转对照 | `artifacts/logging-rotation.json` | 真实常量 10MiB×5=50MiB 硬上界实测；旧主轮转策略下崩溃标记被洪泛覆盖，新策略 critical.log 保住标记 |
| 3 诊断包预算 | `artifacts/logging-package.json` | 尺寸式子 `日志+系统信息+配置+容器开销 ≤ 工单附件上限`；full/essential/minimal 选档；真实导出 ZIP 回读 CRC、零明文泄漏；紧上限裁剪 |
| 4 收集方式对照 | `artifacts/logging-collection.json` | N=20000 固定种子崩溃队列的 TTD 分布、隐私风险闭式值、三种同意/权重场景下的选择 |

测试：`node --test`（仓库根）跑全部 365 个自检，其中 `logging/test/*.test.mjs`
覆盖脱敏、路径、轮转、关键短环、重放确定性、诊断包、收集策略。
