# album

客户端图片查看器翻到了别人的车友会合影，当事人投诉。这条链路有五个洞：列表接口只校验相册
存在、不校验归属；缩略图是长期裸链；本地缓存不按账号隔离；预取走匿名公共通道且不锁相册；
分享链接永久且无法撤回。`album/` 把五处修复做成可运行、可测试的纯逻辑 + 落盘缓存，
不依赖任何外部包，Node 18 自带的 `node:test` 即可跑。

```
album/
├── src/
│   ├── access.mjs        # 相册资源 ACL：请求者必须在资源的可访问名单里；列表取数
│   ├── signed-url.mjs    # 缩略图 HMAC 直链：签名覆盖 图片/请求者/iat/exp/kid，TTL 由刷新周期定
│   ├── account-cache.mjs # 缓存目录按账号隔离（路径段白名单+哈希兜底）+ 落盘 AccountImageCache
│   ├── cache-sim.mjs     # 多账号 workload 确定性仿真：共用缓存泄漏 vs 隔离缓存命中
│   ├── prefetch.mjs      # 预取计划：复用 gallery.preload 窗口，加身份约束与相册范围约束
│   ├── share.mjs         # 分享链接服务端状态：创建/解析/撤回，撤回即时失效
│   └── incident.mjs      # 事故世界、端到端重放、collectMetrics() 三项误差度量
├── test/                 # 8 个文件 79 例（全仓 node --test 共 653 例）
├── bench/
│   ├── cost-model.mjs    # 签名直链 vs 全代理：安全边界 × 带宽成本模型
│   └── cost-results.json # `node album/bench/cost-model.mjs --write` 的计算结果
├── verify.mjs            # 验收脚本：跑三项度量，全部 ≤ 两成且重放一致则退出 0
└── demo-incident.mjs     # 把五个攻击面逐打一遍的可执行演示
```

## 题面要求到代码的落点

| 题面里的洞 | 修复落点 | 关键判定 |
| --- | --- | --- |
| 列表按客户端给的相册标识查，只验存在 | `access.authorizeAlbum` / `listAlbumImages` | `canAccessAlbum(album, principal.id)`，即 `请求者 ∈ album.ownerId ∪ album.members`；身份只取自会话 `principal`，请求体里的 `userId` 不采信 |
| 缩略图长期裸链 | `signed-url.mjs` | `mintThumbnailUrl` 签 HMAC-SHA256，串里含 `u`(请求者)、`i`(签发)、`e`(过期)、`k`(密钥版本)；`verifySignedThumbnailUrl` 验签、验过期、比对当前会话身份 |
| 签名里要有过期时间和请求者，过期时长由刷新周期定 | `ttlForRefreshPeriod` | `exp - iat = refreshPeriodMs`，默认刷新周期 5 分钟（`DEFAULT_REFRESH_PERIOD_MS`）；列表每周期重拉重签，旧链到期作废 |
| 链接不能共用 | 验签时 `principalId` 绑定 | 签给 `u_zhang` 的链在 `u_stranger` 会话里返回 `requester_mismatch`；短 TTL 把转发窗口压到一个刷新周期 |
| 切换账号后本地缓存串图 | `account-cache.mjs` | `<cacheRoot>/accounts/<accountSegment>/thumb/<key>.bin`；隔离做进路径，不依赖切换时清空（清空可能失败） |
| 预取没带上下文、走公共接口 | `prefetch.planPrefetch` / `prefetchImages` | 无已认证 principal 直接 `unauthenticated`、零请求；每个请求 `channel:'authenticated-album'` + `principalId`；`gallery.preload` 的窗口候选逐张核对 `albumId`，越界进 `skipped` |
| 分享永久、无回收入口 | `share.createShareStore` | `revokeShare` 仅所有者可撤；`resolveShare` 每次查服务端状态，撤回后立即 `revoked`；客户端缓存副本不参与判定 |
| 失效判断依赖服务端 | `share.accessShareImage` | 门禁顺序是先问服务端；测试里故意保留客户端缓存字节，撤回后照样打不开 |

## 盯住的三项控制：误差都不超过两成

`node album/verify.mjs` 跑 `collectMetrics()`，用独立 oracle 逐条核对，阈值就是题面的 0.2。
下面是本机一次实跑的结果（固定时钟、固定种子，可复现）：

```
● 1. 列表校验（请求者 ∈ 资源可访问名单）PASS
  请求数 59，与名单 oracle 不一致 0，误差 0.00%
  IDOR 换标识尝试 6，拦截 6（拦截率 100.00%）
● 2. 直链签名（HMAC + 过期时间 + 请求者 + kid 轮换）PASS
  刷新周期网格 7 档（30s~30min），TTL 对周期最大相对误差 0.00%
  时钟相位/越界校验 56 项，不一致 0
  跨请求者共用链接 7 条，拒绝 7；签名篡改 7 条，拒绝 7
● 3. 缓存隔离（按账号目录）PASS
  确定性 workload 1440 事件 / 6 账号；合法命中 oracle=1368
  共用缓存命中率 99.17%，其中跨账号泄漏命中 1200
  隔离缓存命中率 95.00%，跨账号命中 0；隔离命中对合法 oracle 误差 0.00%
  真实落盘隔离：本人读到=true，他人读为 null=true，他人 has=false=true
● 4. 重放确定性 PASS
  可见集合一致=true，签名链接逐字节一致=true
ALL CHECKS PASS（退出码 0）
```

几点说明，避免把“误差”做成挑相位的数字游戏：

- **列表校验**的 oracle 就是资源上的名单本身。舰队包含 4 个相册 × 13 个用户的全组合、
  6 个定向 IDOR 换标识和 1 个不存在标识，共 59 条；实现判定与 oracle 必须逐条一致。
  安全属性（IDOR 拦截、跨账号缓存命中、撤回后放行）要求的是 0，不是两成。
- **直链签名**的 TTL 误差在 7 档刷新周期上取最大值；时钟校验扫了 7 个相位
  （0/0.25/…/0.99/1.0）加过期后 1ms 的边界，而不是只挑一个好相位。
- **缓存隔离**用固定 LCG 生成“同一台设备依次切 6 个账号”的序列。旧的共用命名空间
  跑出 1200 次跨账号命中——那就是投诉里“新账号看到上一个账号图片”的量化；隔离后
  跨账号命中为 0，隔离缓存的 1368 次命中与“同账号重复请求”oracle 完全对齐。
  共用缓存 99.17% 的高命中率里 84% 是跨账号泄漏，不是收益；隔离后 95% 是每账号首轮
  冷启动各 12 张的必然 miss，稳态命中率不变。

**重放一致性**由 `replayAlbumView` 保证：固定时钟下同一相册、同一用户跑两遍，
`visibleImageIds` 深相等，连签名 URL 都逐字节相同（HMAC 确定性）。
对应用例在 `test/incident-replay.test.mjs` 和 `test/access.test.mjs`。

## 两条路线：安全边界与带宽成本，各算一次再挑

缩略图字节怎么走，题面给了两条对照路线。模型在 `bench/cost-model.mjs`，
假设全部显式写在 `ASSUMPTIONS`（2 万活跃用户/月、人均 4 相册、每相册 60 图、
缩略图 160 KiB 月看 30 次、原图 3.5 MiB 月看 6 次、刷新周期 5 分钟），
`--write` 落盘 `cost-results.json`，`test/cost-model.test.mjs` 锁了关键结论。

月流量算出来是：图片 172,800,000 次请求、**117.59 TiB**（缩略图 21.46 + 原图 96.13），
平均 66.7 QPS；列表控制面 1440 万次、160.9 GiB。

| 指标 | 签名直链（选定） | 全部走代理 |
| --- | --- | --- |
| 字节路径 | 客户端 → CDN/对象存储，**图片字节不过应用服务器** | 客户端 → 应用代理 → 存储，**每个字节过自有服务器** |
| 安全执行点 | 3 个：列表 ACL 签发、签名服务持钥、边缘验签/过期 | 2 个：代理每请求校验会话与资源权限、存储凭据只在服务端 |
| 自有应用图片出口 | **0 GiB/月** | **120,410 GiB/月（117.59 TiB）** |
| CDN/存储分发 | 120,410 GiB/月（约 $2,408/月 @ $0.02/GiB） | 0 |
| 自有出口带宽成本 | 约 $12.87/月（仅列表 JSON 控制面） | 约 $9,645.69/月 @ $0.08/GiB（含控制面） |
| 密钥/凭据代价 | 要管 HMAC 密钥环与 kid 轮换、时钟同步 | 不用把签名密钥放到边缘，存储凭据留服务端 |
| 失效速度 | 单链 TTL 内自然失效（≤ 一个刷新周期），换 kid 可即时作废旧钥 | 服务端状态下一次请求即生效（撤回/封号/改权限） |
| 主要残余风险 | 有效期内的链是能力凭证，转发窗口靠短 TTL + 请求者绑定压住 | 代理是带宽/连接/内存瓶颈和 DoS 目标；数据面每请求都要鉴权，一处漏判即全量外泄 |

**挑签名直链。** 两个指标都指向它：带宽上代理把 117.59 TiB/月压在自有出口
（按假设单价约 $9.6k/月，且要为峰值 QPS 和流式转发的背压付容量成本），
签名直链让自有应用的图片出口归零；安全边界上两条路都能把本模块的 ACL、签名校验、
分享撤回做对，签名路线多出来的密钥管理由 `createKeyRing` 的 kid 轮换覆盖，
残余的“TTL 内链可转发”被“有效期=列表刷新周期 + 签名绑定请求者”限制在 5 分钟窗口、
且换账号会话校验直接 `requester_mismatch`。代理不废弃，留作敏感相册或没有密钥管理
条件时的兜底通道——`prefetch.createSignedFetchTransport` 的 transport 注入也允许
把签名器换成代理调用。

反例正是题面点的那种修法：只在列表接口加校验，缩略图裸链不动——列表挡住了
换标识的人，但任何拿到过裸链的人（日志、转发、浏览器历史）仍可直接下载，
`test/signed-url.test.mjs` 里“旧裸链 -> malformed”固化了这道边界。

## 运行

```bash
node --test album/test/          # 本模块 79 例
node --test                      # 全仓 653 例（基线 574 + album 79）
node album/verify.mjs            # 三项误差 + 重放验收，ALL CHECKS PASS 退出 0
node album/demo-incident.mjs     # 五个攻击面的端到端演示
node album/bench/cost-model.mjs --write   # 重算并刷新 bench/cost-results.json
```

## 实现边界（不夸大）

- 这是桌面客户端实验室里的可执行模型：鉴权/签名/撤回是纯函数 + 结构化结果，
  缓存隔离用真实临时目录验证了落盘路径；真实部署里 `principal` 来自服务端会话
  （桌面端走 IPC/令牌），HMAC 密钥放密钥管理而不是写进客户端，CDN 侧用对象存储
  原生签名或边缘校验实现同一套 canonical 串。
- 签名直链的 `principalId` 绑定在“校验方持有当前会话”时最强（本模块验签函数支持）；
  纯 CDN 边缘只验签和过期时，`uid` 是签名内的个性化声明，转发窗口由 TTL 兜底。
- 分享链接按产品语义仍是持 token 即可访问单图的能力链接，本模块补的是所有者可
  即时撤回的服务端状态；它和缩略图签名链是两套机制，撤回不依赖缩略图 TTL。
