# sandbox

插件沙箱：能力白名单（`src/sandbox.mjs`，原有）与「能力 × 路径前缀」授权（`src/pathacl.mjs`，本次新增）。

- `npm test`（`node --test`）：全仓库 **235 / 235 通过**（原 222 + 新增 13）。
- `node sandbox/bench/pathacl.mjs`：重跑深度/规则数校准与两引擎耗时对比，
  退出码 0 表示所有 ±20% 校准带与等价性断言通过，原始数据写入 `sandbox/bench/results.json`。

## 规则模型

一条授权规则就是题目说的二元组合：

```js
{ plugin: 'theme-pack', cap: 'read', root: '/home/u/.config/mini-desktop/plugins/theme-pack/config' }
//                          能力 ∈ read | write | exec        路径根（前缀）
```

- 规则按 `plugin -> cap` 两级分桶（`Map`）：一次校验只取该插件该能力的桶，
  不遍历全部插件的规则；归因取最深命中根、同深按规范键字典序，结果确定。
- 两个校验引擎语义等价、可互换：
  - `acl.checkScan`（方式一）：每次 `realpath` 解析目标 → 规范段 → 桶内逐规则段边界比对；
  - `acl.checkSet`（方式二，**默认 `acl.check`**）：构造期把每个根的规范键放进嵌套 `Map`，
    校验期沿目标段祖先链做 O(深度) 次精确哈希查找，匹配开销与桶内规则数无关。
- 目录清单模式 `createManifestAcl({ plugin, dirs, caps })`：授权单位是显式目录清单，
  用于「插件只该碰自己的一组目录、升级会加新目录」的反例场景（见下）。

## 两个要落地的数

两个数都走「闭式公式 + 真实文件树/真实计时校准」，校准误差在 bench 里断言 ≤ 20%。
环境：Linux 6.18 WSL2、Node v18.19.1、16 CPU；原始数据见 `bench/results.json`。

### 1. 前缀层数 **D = 3**（相对 userData 锚点，不是文件系统根）

深度计数基准是应用 userData 根（Linux `~/.config/mini-desktop`），绝对段数随用户名/平台
变化，不能作为授权约定。代表性布局与各深度的越权触达量（`blastRadius` = 前缀下可触达条目数）：

| 深度 | 候选根（相对锚点） | 公式 blast | 真实 walk | 误差 |
|---:|---|---:|---:|---:|
| 0 | `<userData>`（含 `secrets/` 凭据） | 944 | 946 | 0.2% |
| 1 | `plugins/`（24 个插件，跨插件） | 936 | 938 | 0.2% |
| 2 | `plugins/<pluginId>`（整插件，跨 config/data/cache/logs/bin 五区） | 38 | 40 | 5.0% |
| **3** | `plugins/<pluginId>/<area>`（单个能力区，最坏区 data=10） | **10** | **10** | 0% |
| 4 | `plugins/<pluginId>/<area>/<subdir>`（钉死子目录） | 3 | 3 | 0% |

（d0/d1/d2 实测比公式多 2，正是夹具里的两个符号链接条目，walk 把软链本身也计为可触达目标。）

选层规则（`choosePrefixDepth`）：安全线 `maxBlast = 16`（最大单区 blast=10，预留约 60%
升级增长），从浅到深取第一个 blast ≤ 线的候选——d=2 的 38/40 超限（一条 write 规则在 d=2
能触及 `bin/` 代码区，最大影响是改代码→执行），**d=3 的最坏区 blast=10 在线内，故 D=3**。

稳健性：文件数按 ±20% 缩放（闭式模型与真实重建树各做一遍），三个尺度选出的深度都是 3
（`perturbation.depths = {low:3, base:3, high:3}`，真实树 `scale0.8/1/1.2` 决策均为 3）。

能力与区的映射让 d=3 同时满足最小权限：`read → config/data/logs`、
`write → config/data/cache`、`exec → bin`；同深度下每条规则只覆盖一个同质区。

### 2. 规则数上界 **R_max = 300**

两条独立公式交叉验证：

- **维护规模公式**（细前缀维护成本随插件数线性涨）：
  `R_max = ceil(P_max × k / grid) × grid`，取生态上限 `P_max = 42` 插件、
  每插件深度-3 模板 `k = 7` 条规则（read 3 + write 3 + exec 1）、`grid = 10`
  → 294 向上取整 **300**（`ruleBoundByMaintenance()`，测试锁定）。
- **延迟预算反解**（朴素遍历的容量）：宽度扫点（k=1…600，批次中位数单次耗时）拟合
  `t_scan(k) ≈ 13.4µs + 69.6·k ns`；单次校验 SLA `CHECK_BUDGET_NS = 35µs`
  （≈ 3.5 个 deep-realpath 地板，本机深路径实测约 9.0µs，独立紧循环探针为 9.4–10.6µs）
  反解 `R* = floor((35000 − 13415)/69.6) = 310`。
  **|300 − 310| / 310 = 3.2% ≤ 20%**；模型在 k=300 的预测 34.3µs 对实测中位数 33.8µs，
  误差 1.4%（连续两次运行 R* 分别为 320 / 310，结论不变）。

集合引擎在同一扫点上的拟合斜率约为 0（两次运行 +0.06 / −1.83 ns/规则，属调度噪声；
k=1→600 中位数漂移 5.3%，断言阈值 15%），说明选中的索引引擎把规则数从单次校验的
关键路径上拿掉了；300 是「规则目录」的运维上界，不是索引引擎的性能上限。

## 三个坑的落地

1. **符号链接——解析之后再比较，不做字符串前缀比较。**
   默认解析器 `resolveRealPath` 用 `fs.realpathSync.native` 解析全部软链与 `.`/`..`；
   待创建叶子不存在时回退解析「最长存在祖先」再接回尾段（写新文件也能授权）。
   比较在规范**段数组**上做边界包含。实测夹具把 `escape-link -> <root>/outside`
   建在受权的 `config/` 区内部：复刻的旧字符串前缀检查对
   `config/escape-link/secret.txt` 判放行，两个新引擎都判 `outside_root`，
   解析目标为 `/tmp/pathacl-bench-*/outside/secret.txt`；根内指向同区文件的
   `alias-to-settings` 软链与「授权根本身是软链」的场景均放行（有测试锁定）。
2. **大小写——归一化是固定顺序的纯函数，两侧同折。**
   `canonicalSegments` 是唯一归一入口：`NFC` → 按卷语义决定 `toLowerCase()`
   （用与 locale 无关的默认映射，不用 `toLocaleLowerCase`）。策略显式声明
   `caseSensitive:false`（别名 `caseInsensitive/ignoreCase`），默认 `true` 与
   Linux 卷一致；`detectCaseSensitivity(dir)` 用仅大小写不同的探针自动判卷语义。
   本机实证：`/tmp` 探针为大小写敏感；WSL DrvFs `/mnt/c/Users/30272` 上
   `Data/f.txt` 与 `data/f.txt` 同一对象可开，折叠策略放行异写、敏感策略拒绝。
3. **规则数量——分桶 + 预计算集合索引。** 见上面的扫点与下面的耗时对比；
   规则按插件分桶使真实部署形态（42 插件 / 294 规则 / 每桶 ≤3）的校验贴近解析地板。

**稳定性（题目硬性要求）**：结论是规则与输入的纯函数，不读时钟、不用随机、
不依赖 `Map/Set` 迭代顺序。测试与 bench 都验证：同一请求集合校验两次裁决向量逐元素相同；
规则用固定种子逆序打乱（3 个种子）重建 ACL 后裁决向量一致、`fingerprint()` 相同
（`fnv1a-…-294`）；根路径用不同大小写书写、查询预折叠与否，结论不翻转；
`checkScan` 与 `checkSet` 在 172 条目录请求 + 3000 组随机请求上 `ok/reason` 全一致。

## 反例：配置目录插件改用「目录清单」而不是前缀

插件只需要读自己的配置目录时，给整个用户目录（或 `~/.config`）的前缀是过头授权；
把规则钉死到 `plugins/<id>/config` 这个具体叶子，插件升级新增 `config-v2/` 又会找不到文件。
落地形态是 `createManifestAcl({ plugin, dirs: ['…/config', '…/data', …], caps })`：
清单是随插件版本维护的数据列表，授权引擎直接用规范化集合；升级加目录只需
`acl.addRule(...)` 追加清单条目（测试演示了 `config → config-v2` 的升级路径），
既不放大前缀，也不会被新目录打穿。前缀 D=3 是默认模板；清单模式是「授权面=显式目录集合」
的补充机制，两者共用同一套解析/归一/比对内核。

## 两种校验方式的单次耗时对比（按耗时排序选一个）

同一 R=300 宽度清单桶、同一请求流（50% 最晚命中 + 50% 深层越界，A 的最坏形状），
每次校验都包含两引擎共同的 `realpath` 解析（软链安全的必要成本）。
`node sandbox/bench/pathacl.mjs` 实测（批次中位数，ns/次；两次运行排序一致）：

| 排序 | 方式 | 中位数单次耗时 | 均值 | 说明 |
|---:|---|---:|---:|---|
| 1（选中） | **canonical-set**（预计算规范化白名单 `Map` + 祖先链精确查找） | **12,212 ns ≈ 12.2 µs** | 12,562 ns | 与规则宽度无关（斜率 ≈ 0） |
| 2 | resolve-compare（每次解析 + 逐规则段比对） | 33,800 ns ≈ 33.8 µs | 34,130 ns | 随 k 线性 ≈ 70 ns/规则，k=300 最晚命中 |

**按耗时排序选 `canonical-set`**（中位数快 **2.77×**），因此 `createPathAcl` 的
默认 `acl.check` 就是集合引擎；`checkScan` 保留为参照实现与差分 oracle。

真实部署形态（42 插件 × 7 规则 = 294 条，按插件+能力分桶后桶宽 ≤3）下：
scan 中位数 11.3 µs、set 12.3 µs——两者都贴 realpath 地板（约 9 µs 上下文），
差异在调度噪声内；此时分桶已经把线性遍历限制到个位数规则，集合索引的价值主要在
清单跨版本增长与规模化时保持平坦。扫点全表（k=1…600）在 `results.json`。

## 已知边界（诚实声明）

- 本模块交付的是题目要求的「解析链接之后的路径授权」层。检查与打开之间仍存在
  TOCTOU 窗口（插件可在两步之间换链）；生产硬化的下一极简边界是「原子打开 +
  用 `/proc/self/fd/<fd>` 复核 fd 真实身份、后续全程传 fd」，本模块的
  `resolveRealPath/isSegmentPrefix/canonicalSegments` 可直接作为该层的比对内核。
- 耗时与校准数值是本机 WSL2/Node 18.19 上的观测，不是跨机器统计；bench 每次运行
  重新拟合并断言 ±20% 带，换环境后若 `R*` 与 300 超带，应按实测斜率调整
  `CHECK_BUDGET_NS` 或 `RULE_BOUND`（公式都在 `src/sizing.mjs`）。
- 大小写折叠用 NFC + `toLowerCase`（覆盖桌面常见 ASCII/拉丁路径）；
  Windows/macOS 的完整大小写/Unicode 身份语义部署时应以 `detectCaseSensitivity`
  探测结果配置 `caseSensitive`，必要时接入平台原生路径规范化。

## 文件

- `src/pathacl.mjs` — 规则模型、规范归一、真实路径解析、`checkScan`/`checkSet` 双引擎、
  指纹、`createManifestAcl` 目录清单、卷大小写探针。
- `src/sizing.mjs` — D=3 / R_max=300 的闭式模型：blast 表与选层、±20% 扰动、
  维护规模公式、线性拟合与延迟预算反解、容差判定。
- `bench/fixture.mjs` — 真实文件树/软链/宽清单夹具与递归 walk 计数。
- `bench/pathacl.mjs` — 校准 + 正确性/稳定性门 + 两引擎计时排序；写 `bench/results.json`。
- `bench/results.json` — 最近一次运行的完整原始数据。
- `test/pathacl.test.mjs` — 13 个自检用例（规则模型、段边界、真实软链逃逸、
  大小写、顺序稳定性、3000 组差分、清单升级、两个数的公式与扰动）。
- `src/sandbox.mjs` / `test/sandbox.test.mjs` — 原有能力白名单与 `checkPath`，未改动。
