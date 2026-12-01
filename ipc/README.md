# ipc

主进程与渲染进程通信（请求响应、超时、单向事件、通道白名单）见 `src/ipc.mjs`。

单实例转发见 `src/single-instance.mjs`：第二个实例把 `argv` 通过路径式通道
（Windows 命名管道 `\\.\pipe\<app>`，POSIX Unix domain socket `<dir>/<app>.sock`，
同一个 Node `net` path API）发给主实例，JSON 换行协议 + ack，
带崩溃残留路径探活清理与 `runSingleInstance()` 高层入口。

通道选型的实测对比在 `../bench/channel-bench.mjs`：
本机冷连接（第二实例一次性转发的真实形态）UDS 中位约 51 µs、
TCP loopback 约 608 µs（约 12×）；长连接 RTT UDS 约 9 µs、TCP 约 278 µs（约 30×）。
真实第二实例进程端到端约 87–126 ms，主要是 Node 启动开销。

`node --test` 跑自检。
