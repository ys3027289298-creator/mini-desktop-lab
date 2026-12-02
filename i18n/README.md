# i18n

桌面端多语言的完整闭环：**扫出硬编码 → 响应式热切换 → 布局/格式随语言适配 → 两种落地方案量化选型**。

- `node --test` 跑全部自检（全仓 323 个用例；本模块 46 个：原有 14 + `i18n-system.test.mjs` 32）
- `node i18n/bench/bench.mjs` 跑扫描/宽度/切换/体积基准，结果写入 `i18n/bench/results.json`
- `node i18n/src/scan.mjs i18n/fixtures/app` 直接看扫描报告

## 事故复盘：为什么切成英文后「一半变了、一半还是中文」

三条独立因果链叠加，任何一条没修都表现为「切了语言但界面还是乱的」：

1. **文案来源不统一**：一部分字符串走翻译表（切换生效），一部分硬编码在组件里（翻译表管不到，仍是原文）。
2. **取词时机是一次性的**：文案在界面初始化时取一次就固化进 DOM，语言状态变化后没有任何机制通知引用点重取——所以即使文案全在表里，不重启也不生效。
3. **布局与格式不跟随语言**：英文比中文长约 30%，按中文宽度写死的按钮被截断；左对齐布局遇到阿拉伯语要整体镜像、方向性图标还要跟着翻；日期/数字格式不变（英文界面里出现 `2026年12月2日`）则直接暴露半成品感。

下面三条结论各自对应一个可运行、可测试的机制。

---

## 结论一：未翻译字符串怎么检出——静态扫描 + 动态盲区模型

扫描器 `src/scan.mjs` 是一个零依赖的轻量词法扫描器（不执行被扫代码），流程：

1. 词法提取所有字符串字面量（处理转义、注释跳过、模板插值标记）；
2. 识别翻译调用点 `t('key') / i18n.t('key') / translate('key') / $t('key')`（注释里的示例不计）；
3. 大括号配对解析翻译表的语言块（`'zh-CN': { key: '值' }`），表值按偏移标记为 `table`；
4. 其余 UI 文案候选（含 CJK，或含空格的拉丁散文）中：调用键 → `keyed-arg`；表值 → `table`；被 `+` 链/模板插值包裹 → `dynamic`；剩下的完整字面量 → `hardcoded`；
5. 跨文件把硬编码与翻译表值做同文比对，标出「表里已有、代码又抄了一遍」的重复项；并交叉核对调用键的 `missingKeys / unusedKeys`。

任务口径的两个式子（`scanProject` 报告里直接给出）：

```
未翻译比例 hardcodedRatio = 硬编码字符串数 / 总字符串数
漏检率     missRate      ≈ 动态拼接站点数 / (表词条 + 硬编码 + 动态站点)
```

**在 `fixtures/app`（按事故现场埋的一棵迷你产品源码树：34 个表词条 × 5 语言、12 个翻译调用、6 个硬编码、6 个动态拼接站点）上实扫结果：**

| 指标 | 数值 |
|---|---|
| 翻译表源语言词条 tableSites | 34 |
| 其他语言译文值 translatedValues | 136 |
| 硬编码 hardcoded | **6** |
| 总静态字符串（34 + 6） | 40 |
| **硬编码比例 = 6 / 40** | **15.0%（一成五，与复盘扫描值一致，误差 0）** |
| 动态拼接站点 dynamic（3 模板 + 3 加号链） | 6 |
| **动态占比 → 扫描漏检率估计** | **6 / 46 = 13.0%** |
| 硬编码中与表值同文的重复项 | 3（`welcome` / `delete_warning` / `load_failed`） |
| 调用了但表里缺失的键 | 0 |

关键边界：`'共 ' + n + ' 条'`、`` `删除「${name}」？` `` 这类**拼出来的字符串没有完整字面量**，任何纯静态扫描都看不到成品——漏检率由动态拼接占比决定，本工具把这些站点显式报为 `dynamic` 而不是假装覆盖。要消除这部分盲区，工程上应把拼接改写成「整句模板 + 占位符」（翻译表存整句，语序由译文决定），让动态站点重新变成可扫描的表词条。

```js
import { scanProject, renderScanReport } from './i18n/src/scan.mjs';
const report = scanProject('./path/to/app/src');
console.log(renderScanReport(report));
// report.formulas.hardcodedRatio / missRateEstimate
// report.hardcoded[] / report.dynamic[] / report.missingKeys / report.unusedKeys
```

---

## 结论二：热切换怎么触发——单一 locale 状态 + 订阅广播 + 绑定重渲染

`src/store.mjs` 的 `createI18nStore` 是框架无关的响应式文案中心：

- 所有取词走纯函数 `t(key, vars)`（内部仍是原 `translate` 回退链 + `{name}` 占位插值）；
- `bind(target, key, vars)` 立即渲染一次，并把渲染函数注册为订阅者；`target` 可以是带 `textContent` 的 DOM 节点/假节点，也可以是 `(text) => void` 渲染回调；`detach()` 解除引用；
- `setLocale(next)` 先经 `resolveLocale` 解析，**相同语言 no-op**；否则更新状态、递增 revision，并在同一轮同步通知全部订阅绑定——每个引用重新取词、重新写回，不需要重启、不需要重新挂载界面。

触发链一句话：**语言选择事件 → `store.setLocale` → 广播 locale 变更 → 所有 `bind` 引用点重取文案并重渲染**。

热切换开销就是任务给的式子（`switchCost` 是它的可测实现）：

```
T_switch = N_refs × t_render
```

`N_refs` = 当前绑定的文案引用数（`store.listenerCount()`），`t_render` = 单次取词+插值+写节点耗时。本机 Node v18.19 上用 240 个绑定（一个典型窗口的引用量级）实测：

| 量 | 实测值 |
|---|---|
| 单次绑定重渲染 t_render（200 轮 × 240 次批量均值） | ≈ 0.34 µs |
| 公式预测 T = 240 × t_render | **≈ 0.081 ms** |
| 真实 `setLocale` 端到端（含 240 个监听广播+写节点，10 次交替切换中位） | **≈ 0.113 ms**（样本 0.097–0.36 ms） |

公式与实测同量级（差额是广播/迭代开销），且切换耗时随引用数线性增长——这正是「要改所有取值点」的成本量化：改造后每个取值点变成一个绑定，`N_refs` 就是全界面文案引用总数。

**热切换 vs 重启生效的取舍按切换频率定**（`chooseUpdateStrategy`，成本统一为毫秒当量：一次性改造 `refactorSites × refactorUnitMs`，每次切换热切换 `N·t_render`、重启 `restartMs`）：

- 盈亏平衡切换次数 `breakEven = 改造成本 / (重启耗时 − 热切换耗时)`，默认参数（40 个取值点、每点 1 分钟当量、重启 1200 ms）下 **≈ 2000 次**；
- 高频场景（20 次/天 × 365 天 = 7300 次）→ 模型选 **hot**（热切换总成本 ≈ 240 万 ms 当量 < 重启等待 876 万 ms）；
- 低频场景（0.05 次/天 × 30 天 = 2 次）→ 选 **restart**，但必须提示「语言已选择，重启应用后生效」（`restartNotice`），否则用户会以为切换没成功。

本产品多语言是正式功能、本地化/QA 会反复切换，且桌面端本地资源、引用数可控，因此默认采用热切换；只有少量静态标签的独立模块可以走重启 + 提示。

---

## 日期与数字格式必须随语言走

`src/i18n.mjs` 用 `Intl` 收口格式（Node 全 ICU），锚点日期 `2026-12-02`：

| locale | `formatDate` 输出 |
|---|---|
| zh-CN | `2026年12月2日`（任务里的反例原串） |
| en | `December 2, 2026` |
| de | `2. Dezember 2026` |
| fr | `2 décembre 2026` |
| ar-SA（gregory） | `٢ ديسمبر ٢٠٢٦`（阿拉伯-印度数字；`numberingSystem:'latn'` 时为 `2 ديسمبر 2026`） |

数字同理：`formatNumber(1234567.5,'de') = "1.234.567,5"`，`'en' = "1,234,567.5"`；`formatPercent(0.15,'zh-CN') = "15%"`。`localeConsistencyIssues(text, locale)` 会在非中文界面里检出 `年/月/日` 标记，用来防「英文界面里的中文日期」这类半成品回归。

---

## 结论三：布局适配规则——膨胀预算、自适应宽度、RTL 镜像与图标翻转

`src/i18n.mjs` 提供一组可验证的布局规则：

1. **宽度预算按中文设计稿乘膨胀系数**：`adaptButtonWidth(zhWidth, locale) = round(zhWidth × expansionFactor(locale))`，锚点 `expansionFactor('en') = 1.30`（英文比中文长三成）；de 1.35、fr 1.32、ru 1.28、ar 1.12、ja 0.95，未知语言兜底 1（不放大）。原有 `widthBudget` 系数表与 3 条旧自检保持不变。
2. **控件用 `min-width` 预算 + `width: fit-content` 随内容增长**，超 `maxWidth` 才换行；按钮不用省略号吞文案。`auditButtons(items, locale, {rule})` 复现事故并验证修复：用 em 字宽模型（CJK 1.0em、拉丁均值 0.55em）对夹具 12 个按钮的中英对照实测，英/中平均宽度比 **1.335**，对锚点 1.30 的相对误差 **2.7%**（两成容差内）。

   | 语言 | 旧规则（宽度按中文写死）截断按钮 | 新规则（膨胀预算+自适应）截断 |
   |---|---|---|
   | en | **7 / 12** | **0 / 12** |
   | de | 11 / 12 | 0 / 12 |
   | fr | 11 / 12 | 0 / 12 |
   | ar-SA | 7 / 12 | 0 / 12 |

3. **RTL 整体镜像**：`isRTL('ar-SA') = true`（ar/he/fa/ur）；`mirrorStyle` 把 `textAlign:left→right`、`flexDirection:row→row-reverse`、`marginLeft↔marginRight`、`paddingLeft↔paddingRight`、圆角物理属性成对翻转；实践中优先用逻辑属性 `margin-inline-start / text-align: start`。
4. **图标方向跟着翻**：`iconFlip(icon, locale)` 对方向性图标（`back/forward/chevron-left/arrow-right/reply/indent/...` 及名称含 left/right/back/next/←→ 的图标）在 RTL 下返回 `transform: scaleX(-1)`；中性图标（`settings` 齿轮、`search`、`close`、`star`）不翻——翻了中性图标反而出错。

`layoutRules(locale)` 一次性返回方向、膨胀系数、宽度/溢出/对齐/图标四条规则与镜像样式，可直接作为布局层的适配契约。

---

## 两种实现对照：运行时查表 vs 构建期每语言独立产物

`src/compare.mjs` 对两个方案各算一次**切换耗时**与**加载体积**，再归一化加权排序（默认时间权重 0.6、体积 0.4），并支持硬性预算选型。以夹具真实词条字节均值（34 键 × 5 语言，本机实测 UTF-8 均字节：zh 11.4、en 11.1、de 15.2、fr 15.0、ar 20.4）为输入：

| 指标（34 键规模） | A 运行时查表（全语言单包） | B 构建期每语言独立产物 |
|---|---|---|
| 机制 | 词典+运行时随首包，切语言只发通知重渲染 | 每语言一个裁剪产物，切语言要 reload+重新初始化 |
| 本次切换/首载体积 | **5,985 B**（模型；实际全量 JSON 4,982 B） | **1,594 B**（最大单语产物；实测落盘 897–1,216 B，均值 1,397 B；5 个产物合计 6,985 B） |
| 切换耗时 | **≈ 0.08 ms**（240 引用 × t_render） | **≈ 200.1 ms**（reload 固定开销 200 ms 假设 + 读盘解析 ≈0.02 ms + 重渲染） |
| 加权得分（越低越优） | **0.400（第 1）** | 0.707（第 2） |

外推到 120 键：A 包 ≈ 12,270 B、切换仍 ≈ 0.08 ms；B 最大单语产物 ≈ 3,349 B（约为 A 的 1/3.7）、切换 ≈ 200 ms。真实产物读回+`JSON.parse` 中位耗时 < 0.05 ms/个，B 的耗时主要来自 reload 与重新初始化，而非词典解析。

**选型（按这两项排序 + 预算约束）**：

- 默认体感预算（切换 ≤ 100 ms、单载 ≤ 256 KiB）下，B 的 reload 就超过 100 ms，`pickImplementation` 选 **A 运行时查表**——本任务场景（桌面端本地资源、语言切换要求即时、词典仅十几 KB）两项预算 A 都满足，切换快约三个数量级，体积代价只有几 KB；
- 严格体积预算（单产物 ≤ 4 KB）且能接受 ≤1 s reload 时，约束选型反转选 **B 构建期独立产物**（120 键时单语 3.3 KB vs 全量 12.3 KB）；
- 若语言包需要按需下发、首包体积是硬指标，选 B 或在 A 上做词典分片懒加载（`createI18nStore` 的 bundles 可按语言注入，接口已预留）。

基准脚本里的选型断言与频率断言都是硬失败条件，数值波动不影响排序与结论。

---

## 确定性：同一份文案渲染两次必须相同

所有渲染都是纯函数：回退链/语言块用有序数组与固定链顺序，占位替换按正则顺序，输出不依赖对象键遍历顺序、不使用随机数或时间戳。测试覆盖：同一 key 连渲两次相等；两套独立 store 按相同语言顺序对 5 语言 × 34 键全量快照 `JSON.stringify` 逐条一致；扫描报告与对照模型同参两次 `deepEqual`。

## API 速览

```js
// 既有（行为不变）
resolveLocale(systemLocale, supported)   // 精确→下划线转连字符→基语言→首个
translate(bundles, locale, key, fallback) // 精确→基语言→默认→键名
widthBudget(baseWidth, locale)           // 旧宽度系数表（保留）
isRTL(locale)                            // ar/he/fa/ur

// 格式与布局（src/i18n.mjs）
formatDate(value, locale, options?) formatNumber(value, locale, options?) formatPercent(value, locale, options?)
localeConsistencyIssues(text, locale)
expansionFactor(locale) adaptButtonWidth(zhWidth, locale)
textWidthEm/textWidthPx/meanWidthRatio
mirrorStyle(style, locale) iconFlip(icon, locale) directionForLocale(locale)
auditButtons(items, locale, { rule:'fixed-zh'|'adaptive' }) summarizeAudit(rows) layoutRules(locale)

// 扫描（src/scan.mjs）
scanProject(root, { sourceLocale }) → 报告（hardcoded/dynamic/formulas/...）
scanSourceText(source, { file }) tokenizeSource(source) analyzeTableFile(source) renderScanReport(report)

// 响应式（src/store.mjs）
createI18nStore({ bundles, locale, supported, fallback })
//   .t(key, vars) .setLocale(next) .subscribe(fn) .bind(target, key, vars)
//   .getLocale() .getRevision() .listenerCount()
switchCost({ refs, perRenderMs }) measurePerRender(fn) simulateHotSwitch({ refs, renderOne })
chooseUpdateStrategy({ switchesPerDay, days, refs, perRenderMs, restartMs, refactorSites, refactorUnitMs })

// 方案对照（src/compare.mjs）
compareImplementations({ locales, keys, avgBytesPerKeyByLocale, reloadOverheadMs, refs, perRenderMs, ... })
rankStrategies(rows, { weights }) pickImplementation(comparisonOrRows, { maxSwitchMs, maxLoadBytes })
```

## 文件结构

```
i18n/
├── README.md                     # 本文件
├── src/
│   ├── i18n.mjs                  # 回退/RTL（原有）+ 本地化格式 + 布局适配规则
│   ├── scan.mjs                  # 未翻译字符串扫描器与漏检率模型
│   ├── store.mjs                 # 响应式热切换 store、开销公式、频率取舍
│   └── compare.mjs               # 运行时查表 vs 构建期产物的指标/排序/选型
├── test/
│   ├── i18n.test.mjs             # 原有 14 条自检（未改动）
│   └── i18n-system.test.mjs     # 新增 32 条系统自检
├── bench/
│   ├── bench.mjs                 # 基准脚本（生成 results.json）
│   └── results.json             # 最近一次实测数据
└── fixtures/app/                 # 被扫描的模拟产品源码树（埋点 15% 硬编码）
    └── src/
        ├── i18n/table.mjs        # 34 键 × 5 语言翻译表
        ├── i18n/index.mjs        # 夹具取词入口
        ├── ui/toolbar.mjs dialog.mjs list.mjs
        └── main.mjs
```
