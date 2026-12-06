# mini-desktop-lab

桌面端方向的模块集合。`node --test` 跑全部自检。

## 相册安全链（album/）

图片查看器翻到别人的车友会合影后的五处修复：列表接口的相册资源 ACL（请求者必须在
可访问名单里）、缩略图 HMAC 签名直链（含过期时间与请求者，TTL 由列表刷新周期定）、
本地缓存按账号目录隔离、预取带身份且限当前相册、分享链接服务端可撤回。

- 设计与验收对照：[`album/README.md`](album/README.md)
- 单独跑相册自检：`node --test album/test/`（79 例）
- 三项误差（列表校验/直链签名/缓存隔离 ≤ 两成）与重放一致性验收：`node album/verify.mjs`
- 签名直链 vs 全代理的安全边界与带宽成本对照：`node album/bench/cost-model.mjs`
- 事故端到端演示：`node album/demo-incident.mjs`
