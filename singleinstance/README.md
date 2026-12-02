# singleinstance

`node --test` 跑自检。

单实例的三条结论都在 `src/singleinstance.mjs` 里，可以独立于平台跑：

**锁的有效性判据** — `lock 有效 ⇔ 锁文件存在 ∧ 记录可解析 ∧ 持有者进程仍在运行`
（`isLockValid` / `tryAcquire`）。只按「文件存在」判断，进程被任务管理器结束后残留锁会挡住下一次启动；
只按「时间戳超时」判断，持有者还活着时会被第二个实例抢走。进程探测不到时退回时间戳：
`unknown: 'strict'` 保守认为锁仍有效，`'lenient'` 直接接管。

**意图转交** — 后启动的实例不退出：`createIntentInbox` 缓存「用户想打开」和
「把窗口拉前」，先启动的实例窗口就绪后（`markReady`）处理，激活按
`activationSteps(platform)` 执行。送达失败返回 `retryAfterMs`，用户不会看到「两个都没反应」。

**锁的位置** — `lockPath(configDir)`，由配置目录派生，与程序路径无关。
绿色版和安装版共用配置，所以也共用同一把锁；Windows 上路径先做大小写/分隔符归一。

两种实现对比如下（`INSTANCE_STRATEGIES`，`rankStrategies` 先比可靠性、再比平台成本）：

| 实现 | 可靠性 | 平台成本 | 说明 |
| --- | --- | --- | --- |
| 系统单实例通道 | 0.95 | 1 | 互斥与释放由系统保证；需区分 second-instance/activate 与崩溃后重启 |
| 文件锁 | 0.85 | 3 | 跨平台，但要自己处理原子写、残留锁、pid 探测和超时兜底 |

按这两项排序，默认选 `systemChannel`（`chooseStrategy()` 返回 `systemChannel`）。

`simulateStartups` 用固定脚本重放启动序列，时间全来自脚本，同一串操作重放两次结果逐字段相同。
