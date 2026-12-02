# power

电源管理：休眠阻止、唤醒恢复、电池策略、防抖。`node --test` 跑自检。

## 休眠唤醒后定时任务错乱：三个结论

### 结论一：休眠期间的触发点全部折叠成一个

单调时钟（`setInterval` 风格）在系统休眠时不走，唤醒后把累积的触发点在同一瞬间补出，表现为「跑了两遍」乃至 N 遍。

折叠判据：

```
due      = floor((now - lastRunAt) / intervalMs)          // 休眠期间积压的到期点，仅用于记录
runs     = 1  (idempotent 且未过期)  |  0  (其余)          // 永远不等于 due
runAt    = now                                            // 折叠后的时刻取休眠结束那一刻
records  = O(1)，跳过/折叠的数量放在 meta 里，不逐条入队
```

合并与否由任务语义决定：

- **幂等任务**：`due` 个触发点折叠成 1 次，在唤醒时刻执行（`planWakeRecovery` → `folded`）。
- **不幂等任务**：补跑会产生重复副作用，全部跳过并记一条 warn，跳过数写进 meta（`skipped-non-idempotent`）。

### 结论二：中断容忍阈值按任务定义，不用调度器固定值

旧实现的 `maxMissed` 是调度器里写死的次数，与任务无关，超过就直接跳到下一周期 —— 这是「漏了」的来源。

改为任务自带 `tolerableInterruptionMs`（任务能容忍的最长中断）：

```
expired = (now - lastRunAt) > tolerableInterruptionMs
```

- 未过期：按结论一折叠或跳过。
- 已过期：放弃补偿（数据已不具时效意义），记 warn，`nextRunAt` 对齐到下一周期
  `lastRunAt + (due + 1) * intervalMs`，保持原相位，避免每次唤醒后逐渐漂移。
- 同一中断时长对不同任务可以结论不同（容忍 60s 的任务补，容忍 10s 的任务弃）。

### 结论三：超时判断以墙上时间为基准，不数定时器 tick

部分系统在电池模式下限流后台定时器，把 1s 的 tick 拉长到几十秒。若超时判断依赖 tick 计数，本该超时的任务会一直挂着。

- `checkTimeout` 只用墙上时间差值：`elapsedWallMs = now - startedAt`，tick 被合并期间墙上时间照常前进。
- `timerDrift` 标记被限流的定时器：观测间隔 / 期望间隔 > 1.2（验收要求的 20% 误差上限）即 `coalesced`，被标记的定时器只能当唤醒手段，不能再当计时基准。
- `detectClockRollback` 处理墙上时间方案的代价：NTP 校时或手动改时间导致回拨时不误判超时。

## 取舍

| 方案 | 数据完整性 | 唤醒瞬间压力 | 适用 |
|---|---|---|---|
| 醒来补全全部触发点 | 完整 | 可能瞬间打爆队列/下游 | 仅在 due 很小且任务不幂等也要逐次执行时 |
| 只补一次（本实现） | 跳过的点有日志可审计 | 平稳，O(1) | 周期性轮询/刷新类任务 |

**反例**：若按 `休眠时长 / 周期` 算补跑次数，1s 周期休眠一周得到 604800 次，直接撑爆队列。本实现下该场景 `due = 604800` 但 `runs` 恒为 0 或 1。

## 两种计时实现对照（按准确度与实现复杂度排序）

| 实现 | 准确度（1–5，越高越好） | 实现复杂度（1–5，越低越好） | 问题 |
|---|---|---|---|
| 单调时钟累加 tick | 2 | 2 | 休眠后失真；电池模式 tick 被合并，超时与补偿双双出错 |
| 每次触发记录墙上时间、按差值判断（选用） | 4 | 3.5 | 需处理时钟回拨（`detectClockRollback`）与漂移（`timerDrift`） |

准确度权重高于复杂度 —— 这是正确性缺陷而非性能调优，且回拨/漂移的额外复杂度已被两个小函数收敛，所以选墙上时间差值方案。实践中是混合形态：单调时钟只负责「到点唤醒」，醒来后的一切判断（折叠、过期、超时）都回到墙上时间。

## 确定性

`planWakeRecovery` 是纯函数，时间由参数 `now` 注入、无内部状态：同一段休眠唤醒过程重放两次返回深相等的规划，触发次数一致。±20% 的计时抖动（`now` 在 `[0.8n, 1.2n]` 内扰动）不改变幂等任务恒 1 次、不幂等任务恒 0 次的结论。

## API

- `shouldBlockSleep(reason)` — 下载/同步/演示/上传期间阻止休眠
- `catchUpAfterWake(...)` — 旧版按次数补偿，保留兼容；新代码用 `planWakeRecovery`
- `countDueTriggers({ lastRunAt, intervalMs, now })` — 积压到期点计数，只用于记录
- `planWakeRecovery({ lastRunAt, intervalMs, now, idempotent, tolerableInterruptionMs })` — 唤醒恢复规划
- `checkTimeout({ startedAt, timeoutMs, now })` — 墙上时间超时判断
- `timerDrift({ expectedIntervalMs, observedIntervalMs, toleranceRatio })` — 定时器限流/漂移检测
- `detectClockRollback({ previousAt, now })` — 时钟回拨检测
- `refreshPolicy(...)` / `debounceEvents(...)` — 电池降频与电源事件防抖
