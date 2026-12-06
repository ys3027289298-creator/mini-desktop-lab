# config — 启动配置治理（连错环境事故修复）

`node --test` 跑自检；本模块测试：`node --test config/test/`（64 个用例）。

## 事故链

桌面客户端发版后，几十个用户的数据写进了**测试环境数据库**，生产库丢了这批记录，追回花了三天。根因在启动读配置的三级回退：

```
远端配置中心  →  本地缓存的上一份  →  代码里的默认值（开发时填写，指向测试环境）
```

全新安装的机器没有本地缓存；配置中心偶尔超时不可达；于是正式版客户端落到了指向测试库的代码默认值。**默认值指向真实环境是最要命的一处**——它把「配置缺失」静默变成了「连错库」。

## 修复后的启动链（式子）

三个能承载环境配置的来源**依次尝试**，每个候选都必须通过「环境标识一致 + schema 可理解 + 端点可用」校验：

```
resolve(identity) = firstValid(
  remote   配置中心（带超时，请求携带 supportedSchema 做版本协商）
  → cache  <cacheRoot>/<appId>/<env>/config-last-good.json（上次成功配置，按身份隔离）
  → baked  运维打包时写入的兜底配置（打包门禁校验 env == 构建环境）
  → safeDefaults  环境无关的安全默认值（env=null、无任何端点，仅作阻断探针）
)

firstValid 为空  ⇒  decision = block
                  ⇒  渲染明确错误页（错误码 + 各来源尝试记录 + 联系人）
                  ⇒  客户端不进入主界面、不发起任何数据连接
```

关键不变量：

- **默认值不指向任何真实环境**。`SAFE_DEFAULTS` 没有 env、没有端点，`validateSafeDefaults` 会把「指向 test/prod 的默认值」判为违规；它在解析链里永远校验失败，只能走到阻断页。
- **全部失败必须阻断**，而不是继续。阻断产物是结构化错误页契约 `buildBlockPage()` 与可直接加载的 `renderBlockPageHtml()`，包含稳定错误码（如 `CONFIG_START_BLOCKED_ALL_SOURCES_FAILED`）、每个来源的状态/原因、联系团队与邮箱、重试/日志/联系动作。
- **超时不再直接打不开**：中心超时归一为 `{ ok:false, reason:'timeout' }`，链继续降级到缓存与打包兜底；只有兜底也不可用才阻断。

## 需求 → 实现 → 测试对照

| 题面要求 | 实现 | 自检 |
| --- | --- | --- |
| 三来源依次尝试，全失败阻断启动 + 明确错误页 + 联系人 | `resolveConfig`（`src/config.mjs`）、`buildBlockPage`、`renderBlockPageHtml` | `config/test/config.test.mjs`：解析链 5 个场景、阻断页/HTML 转义 |
| 默认值不得指向任何真实环境 | `SAFE_DEFAULTS`、`validateSafeDefaults`、`scanEndpointTargets` | 「安全默认值无端点」「旧 dev 默认值被识别」 |
| 配置中心超时的体验问题：本地兜底指向生产、运维打包写入 | `loadStartupConfig` + `packagedRecord`；示例 `examples/baked.production.json`（`.example` 保留域占位） | 「中心超时+打包兜底命中」「兜底命中补种缓存」 |
| 打包时校验环境标识与构建环境一致，不一致打不出包 | `validateBakedConfig` / `assertPackagedConfig`；CLI `scripts/check-package-config.mjs`（失败退出码 1） | `config/test/packaging-gate.test.mjs`（CLI 0/1/2 三种退出码）、门禁正反用例 |
| 多环境共存：正式版/测试版缓存目录同一 → 按应用标识+环境名隔离 | `cacheRelativePath = <appId>/<env>/config-last-good.json`、`cacheScopeKey`、`createMemoryCacheStore`/`createFileCacheStore`；记录内 env 标记二次校验 | 路径隔离、真实临时目录双文件、跨环境缓存被拒、`incident-replay` 场景二 |
| 版本协商：客户端带支持的配置版本，服务端返回能理解的版本，保留多版本 | `negotiate`、`isCompatible`、`compareSemver`（`src/negotiation.mjs`）；`buildCenterUrl` 带 `supportedSchema` | 老客户端拿旧 schema、新客户端领先降级、minClient 门禁、撤回/作用域过滤 |
| 保留个数由在用版本分布定，覆盖九成，其余强制升级 | `planRetention(distribution, versions, {targetCoverage:0.9})`、`effectiveKeepCount` | 95%/90%/全员最新/全老队列/无版本 五组分布 |
| 配置也要能回滚：历史版本 + 一键切回；保留期由最晚发现时间定 | `createConfigHistory`、`rollbackTo`（append-only + `restoredFrom` 审计）、`retentionDaysFromDiscovery`、`prune(maxDiscoveryDays)`、`planRollbackTarget`（`src/history.mjs`） | `config/test/history.test.mjs` 11 个用例 |
| 同一次启动重放两次给出同样的环境判定 | 核心判定全部纯函数（无时钟/随机/IO），IO 在 `loadStartupConfig` 外层 | 「确定性：重放 deepEqual」+ `incident-replay` 验收场景 |
| 两条路线各算灵活性代价与安全边界，照指标挑一条 | `ARCHITECTURE_ROUTES` + `chooseArchitecture` + `IMPLEMENTED_ARCHITECTURE` | 路线决策测试（默认选中心+兜底；放宽硬约束且安全门槛 9 时纯打包胜出） |

`config/test/incident-replay.test.mjs` 把整条事故链写成 6 个端到端场景（默认值指向、环境隔离、协商双向、九成留存、配置回滚、重放一致），是验收主线。

## 打包门禁（接入打包流程）

```bash
node config/scripts/check-package-config.mjs \
  --app-id mini-desktop \
  --build-env production \
  --config config/examples/baked.production.json
# 成功：[config-gate] 通过：appId=mini-desktop env=production ... （退出码 0）
# 失败：[config-gate] 打包配置校验失败，禁止出包：
#         - env_mismatch:baked=test build=production
#       （退出码 1，CI/打包流水线据此中止）
# 参数缺失：退出码 2
```

校验内容：`baked.env` 归一化后必须等于 `--build-env`（核心）；`appId` 一致；`configVersion`/`schemaVersion` 合法；至少一个端点且端点值形态合法。建议在 Electron 打包的 before-pack 钩子与 CI 的出包作业里各跑一次。

## 缓存隔离布局

```
<cacheRoot>/
  mini-desktop/
    production/config-last-good.json   # 正式版读写
    test/config-last-good.json         # 测试版读写（同机共存也不串）
    staging/config-last-good.json
```

路径段来自 `normalizeAppId`（`^[a-z0-9][a-z0-9.-]{0,63}$`）与环境别名注册表，`../`、空格等注入直接拒绝。即使隔离被人为破坏，`validateConfigRecord` 的 `env_mismatch` 硬闸仍会拒绝跨环境记录并降级到打包兜底。

## 版本协商协议

请求（中心 URL 查询参数或头）：`appId`、`env`、`supportedSchema`（客户端能解析的最高配置 schema 整数版本）、`clientVersion`（App 语义化版本）。

服务端从保留的历史版本中：

1. 过滤撤回版本与作用域不符版本；
2. 保留满足 `schemaVersion <= supportedSchema` 且 `minClientVersion <= clientVersion` 的版本；
3. 按 `seq/publishedAt` 取**最新的兼容版**返回。

两个方向的独立发版都有出路：

- **配置先改**（新 schema 含老客户端不认识的字段）：协商不会把高 schema 发给老客户端 → 不崩；客户端侧还有 `schema_too_new` 硬闸与未知字段告警/剥离（前向兼容）双保险。
- **客户端先发**（服务端还没有新 schema）：返回最新旧版，`clientAhead` 告警，新功能标志缺失时按开关降级（不可用而非崩溃）。
- 无任何兼容版本：`{ decision:'force_upgrade', upgradeClientVersion }`，客户端引导强制升级。

## 多版本留存（九成规则）

`planRetention` 先把每个在用客户端队列映射到它协商到的配置版本，再按新旧顺序枚举「只保留最新 K 个版本」的覆盖率，取满足 `coverage >= 0.9` 的最小 K：

```
K = min { k : Σ users(cohort whose negotiated version ∈ newest-k) / totalUsers ≥ 0.9 }
保留 = newest K 个配置版本；清理 = 其余；未覆盖队列 = 强制升级对象
```

例：700 人 schema5 / 200 人 schema4 / 100 人 schema1 → K=2（覆盖 90%），保留 cfg-5、cfg-4，schema1 的 100 人（10%）强制升级。实际保留个数还与回滚窗口要求取大：`effectiveKeepCount(plan, { rollbackKeepCount }) = max(...)`。

## 配置回滚与保留期

- 历史 append-only：`publish` 新版本；`rollbackTo(version, {by, reason})` 复制目标记录生成一条 `kind:'rollback'`、`restoredFrom` 指向旧版的新条目，当前生效内容立即切回，审计链完整、可再切。
- 保留期：`retentionDaysFromDiscovery(观测到的各次问题发现延迟天数) = max(...)`——最晚多久能发现配置事故，历史就至少留多久。`prune({ now, maxDiscoveryDays, keepLast })` 只清超窗条目，当前版本与最近 `keepLast` 条受保护。
- 客户端回滚后若本地缓存里是更新 schema 的配置，会被 `schema_too_new` 拒绝并落到随旧包发布的兜底配置，不会出现「旧客户端读新缓存崩」。

## 路线对比与选择

| 维度 | 路线 A：配置中心 + 兜底 | 路线 B：配置打进安装包 |
| --- | --- | --- |
| 灵活性收益 | 9/10：配置分钟级生效，按环境/版本下发，配置可独立一键回滚 | 3/10：改端点/开关/回滚都要走整条发版线 |
| 灵活性代价 | 6/10：要处理多来源优先级、超时与陈旧缓存、版本协商、多版本留存、身份隔离、历史审计 | 2/10：单一来源、无协商面 |
| 安全边界（落地控制后） | 8/10 → 混合形态 9/10：全失败阻断 + 构建门禁兜底 + 双隔离 + 协商 + 回滚审计；残余风险是中心被推坏配置，由记录校验、历史回滚、last-good 缓存缓解 | 9/10：信任链最短；但本次肇事默认值本身就是包内配置，**没有构建期环境校验时边界不成立**，加门禁后才到 9 |
| 配置热变更 / 热回滚 | 支持 | 不支持 |

决策规则（`chooseArchitecture`）：把「配置变更与回滚不得依赖客户端发版」作为硬约束（题面中两条线独立、且要求配置能单独回滚），再要求安全边界 ≥ 8，在合格路线中取灵活性最高者 → **选 A**。实际落地为 **A 为主、把 B 的构建期校验包内配置作为最后一层兜底**（`IMPLEMENTED_ARCHITECTURE`）：拿到 A 的灵活性与独立回滚，又用 B 的稳定性兜住中心超时/冷启动；打包门禁把 B 路线自身的误配风险拦在出包前。

反例（只在发版说明里写「别连错库」）不构成控制——没有人会读，也没有任何运行时强制力；本方案的每一条都有可执行校验与测试。

## 启动壳接线示例

```js
import { loadStartupConfig, renderBlockPageHtml } from './config/src/index.mjs';

const decision = await loadStartupConfig({
  appId: 'mini-desktop',
  env: process.env.BUILD_ENV ?? 'production',   // 构建时注入，与打包门禁一致
  supportedSchema: 3,                           // 与本客户端解析器支持的 schema 对齐
  fetchRemote: () => fetchRemoteConfig({
    url: buildCenterUrl('https://config-center.example.com/v1/config', {
      appId: 'mini-desktop', env: 'production', supportedSchema: 3,
    }),
    timeoutMs: 3000,
  }),
  cacheStore: createFileCacheStore(app.getPath('userData')),
  packagedRecord: readBundledConfig(),          // 打包写入、已过门禁的兜底配置
});

if (decision.decision === 'block') {
  mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(renderBlockPageHtml(decision.errorPage)));
  return; // 不创建业务窗口、不初始化数据层
}
applyConfig(decision.config);                   // 来源见 decision.source，可上报埋点
```

## 文件

```
config/
  src/config.mjs        身份/校验/打包门禁/缓存隔离/远端拉取/纯解析链/错误页/路线决策
  src/negotiation.mjs   版本协商、兼容性、分布驱动的留存 K 计算
  src/history.mjs       append-only 历史、一键回滚、发现窗口保留期清理
  src/index.mjs         统一出口与别名
  scripts/check-package-config.mjs  打包流程门禁 CLI
  examples/baked.production.json    生产兜底配置示例（占位域，真实值运维注入）
  test/*.test.mjs       64 个自检（含 CLI 子进程测试与事故重演场景）
```
