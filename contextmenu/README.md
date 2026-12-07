# contextmenu

右键菜单：定位夹取、项状态（置灰 vs 隐藏）、键盘导航、选择上下文、事件顺序与危险删除确认。菜单是离危险操作最近、状态最多的组件 —— 这份文档把叙述里的五起问题和最后的量化对比翻译成可自检的判据。

- 跑本模块自检：`node --test contextmenu/test/contextmenu.test.mjs`（61 个用例）
- 跑全仓库：`npm test`（740 个用例）
- 重跑两种策略的量化对比：`npm run sim:contextmenu`（结果写入 `contextmenu/sim/results.json`）

## 事故链

右键菜单跟着鼠标坐标走，菜单宽高固定。贴屏幕右 / 下边缘时菜单超出视口，超出部分被裁掉：用户看到的菜单比实际短，看到的位置和能点的位置对不上。与此同时，业务把「禁用」做成了「隐藏」——不可用的项被直接移出列表，下面的项整体上移一格；用户记着删除在第五行，点第五行，命中的却是原始列表的第七项，这是误删的直接原因。键盘方向键跳过了禁用项，却没跳过隐藏项，因为导航基于渲染后的列表，隐藏项在里面已经不存在，两套索引之间隔着偏移量。多选三行记录后右键，删除文案仍是单数，构建菜单时没拿到选择集。点菜单外部关闭的监听挂在文档冒泡阶段，和项点击的先后顺序反了，先关后点。三起误删之后加了二次确认，确认里写明要删几条，误删率压到接近零。

| # | 问题 | 原来的做法 | 现在的判据 | 关键函数 |
| --- | --- | --- | --- | --- |
| 1 | 贴边超界被裁 | `left = x`、`top = y` | `left = min(x, view.width - size.width)`，上边同理；`flipped = 夹后位置 < 鼠标位置` | `place` |
| 2 | 禁用项隐藏导致行位跳动 | 禁用项从列表删除 | 禁用项保留行位并置灰；只有 `hidden` 标志才移出渲染列表 | `layoutRows` / `buildRows` / `indexMap` |
| 3 | 键盘漏掉隐藏项、索引偏移 | 在渲染列表上找可导航项 | 在**原始列表**上用统一谓词跳过 `disabled` / `hidden`，返回原始下标 | `move` / `isNavigableItem` / `handleKey` |
| 4 | 多选删除显示单数 | 构建函数不收选择上下文 | 选择集（数组 / Set / Map / 条数 / 上下文对象）传进 `buildContextMenu(list, context)`，删除文案带条数；不传就是默认「删除」 | `buildContextMenu` / `formatDeleteLabel` |
| 5 | 关闭与点击顺序反了 | 文档冒泡关闭，项点击无阻断 | 外部关闭挂文档**捕获**阶段且按目标归属判定；项点击在目标阶段 `stopPropagation` | `createContextMenuGraph` / `clickPlan` |
| 6 | 误删无最后闸门 | 点删除直接执行 | 删除走 `deleteConfirmSpec`（文案「删除 N 项」、danger 色、默认焦点在取消），`executeDelete` 未确认零删除 | `deleteConfirmSpec` / `auditDeleteConfirm` / `executeDelete` |
| 7 | 重放结果不稳定 | 渲染依赖残留状态 | `replay(events)` 纯状态机，同一份事件跑两遍轨迹逐字段相同 | `replay` |

## 结论一：位置要夹住，翻的判据是夹完的位置小于鼠标位置

`place(x, y, size, view)` 返回 `{ left, top, flippedX, flippedY }`：

```js
const left = Math.min(x, Math.max(0, view.width - size.width));
const top  = Math.min(y, Math.max(0, view.height - size.height));
// flippedX = left < x，flippedY = top < y
```

- 右边距不够时 `left` 被夹到 `view.width - size.width`，底边同理；`Math.max(0, …)` 只在菜单比视口还宽时把余量托到 0，保证不出负坐标。
- `flippedX / flippedY` 不是「是否贴边」的另算，而是直接比较夹出来的位置和鼠标位置：夹完还在指针右 / 下方（相等不算）就不翻，被夹到指针左 / 上方就标记翻转。调用方据此把菜单翻到指针的左 / 上侧，动完之后不再超界。
- 这条算法不依赖菜单内容，任何固定尺寸的弹出层（下拉、tooltip、日期面板）都成立；测试里用 320×240 小视口遍历了鼠标坐标网格，断言夹后四边都在视口内且翻转标记与比较结果一致。

事故场景的数值：1920×1080 视口、224×372 的菜单、鼠标在 (1872, 1000)，夹出 `left=1696`、`top=708`，两个翻转标记都为 `true`，菜单右边和底边恰好贴齐视口。

## 结论二：禁用置灰保位，隐藏才移除

项有两个正交的状态标志：

- `disabled: true`（或 `enabled: false`、装饰后的 `clickable: false`）——**这项在，但当前不能用**。正确渲染是保留它的行、加灰态样式与 `aria-disabled`、不响应点击；行号和原始下标都不变。
- `hidden: true`——**业务上这项在当前上下文根本不该出现**（平台不支持、权限不够、类型不匹配）。它才不产生行。

`layoutRows(list, strategy)` 产出渲染行，每行带 `originalIndex`（原始列表下标，点击 / 键盘的身份）和 `rowIndex`（渲染行号）：

- `strategy: 'gray'`（默认，正确做法）：只跳过 `hidden`，`disabled` 行 `grayed: true`。
- `strategy: 'hide-disabled'`（事故里的旧做法，保留它是为了量化对比）：`disabled` 也被删掉。

`indexMap(list, strategy)` 给出 `rowToOriginal` 与 `originalToRow`（隐藏项对应 `-1`），把「两套索引的偏移量」显式化。

事故夹具（删除是稳定布局的第五行，其上有两个禁用项）：

```
原始列表（1-based）: 1 打开  2 在新窗口打开[禁用]  3 快速预览[禁用]
                     4 下载  5 删除★  6 重命名  7 彻底删除[危险]  8 压缩
gray 布局第五行  → 原始下标 4 = 删除      （记忆命中）
hide 布局第五行 → 原始下标 6 = 彻底删除  （「点第五行，那一行现在是第七项」）
```

`evaluateClick(STORY_LIST, 'hide-disabled', { rememberedRow: 5, jitter: 0 })` 的结局是 `misdelete`，落点 `originalIndex: 6`、`rowId: 'purge'`——错位 + 危险项就是误删的直接原因；同一夹具在 `gray` 下结局是 `hit`。

## 结论三：键盘导航基于原始列表，索引是原始下标

`move(list, index, dir)` 保留仓库原有签名与循环语义，但可导航谓词统一走 `isNavigableItem`（`hidden` / `disabled` / `enabled:false` / `clickable:false` 都跳过），因此：

- 传入原始业务列表或 `items()` 装饰列表都正确；返回的 `index` 永远是**传入列表的原始下标**。
- 刚打开时光标为 `-1`：向下从第一个可导航项开始，向上从最后一个开始（旧实现对向上的无光标情况也会回到第一个，这里一并修正）。
- `navigableIndexes` / `firstNavigable` / `lastNavigable` / `handleKey`（方向键、Home、End、Esc、Enter）是同一套判据的投影；`replay` 里的按键序列直接驱动它。

事故列表 `[a, 禁用 b, 隐藏 c, d, 禁用 e, f]` 上连续向下的原始下标序列是 `0 → 3 → 5 → 0 → 3`：一次跨过禁用项和渲染列表里不存在的隐藏项，且游标身份始终是原始下标，不存在偏移。

## 结论四：选择集传进构建函数，文案才带条数

`buildContextMenu(list, context)`（别名 `buildMenu` / `createContextMenu`）遵循本模块 `list-first` 约定；`context` 可以是：

- 选择 id 数组、`Set` / `Map`、单个字符串、表示条数的数字；
- `{ selection | selected | ids | rows, selectionSize | count }` 对象；
- 也支持 `buildContextMenu(selection)` 这种首参直接是上下文的简写（此时用 `DEFAULT_ITEMS`）。

删除条目（`id/action/role === 'delete'`、`countAware` 标记或文案恰好是「删除」）在 `selectionSize > 0` 时把文案解析为 `删除选中的 N 项`（`label`），并附 `compactLabel = 删除 N 项`、`selectionCount`、`selectionIds`；自定义 `countLabel: '删除 {n} 条'` 模板会替换 `{n}`。**不传上下文或条数为 0 时保持原始默认文案「删除」**——默认文案是构建函数没有拿到上下文的显式信号。「删除全部」「彻底删除」这类带后缀的危险条目不会被自动改写，避免张冠李戴。

选中三行的叙事场景：`buildContextMenu(DEFAULT_ITEMS, { selection: ['r1','r2','r3'] }).deleteItem.label === '删除选中的 3 项'`。

## 结论五：事件顺序由三段决定——捕获关外部，项点击阻止冒泡

DOM 事件流分捕获（根 → 目标）、目标、冒泡（目标 → 根）三段。正确接线：

1. 文档上的**捕获阶段** `click` 监听负责外部关闭：它最先跑，但判定必须基于目标归属——目标是 `outside` 节点才 `close('outside')`；目标是 `menu` 或 `item:*` 时记录 `inside: true` 并放行。
2. 菜单项在目标阶段处理动作，第一行调用 `event.stopPropagation()`，冒泡段因此不会到达文档上的任何冒泡监听（包括旧式的文档关闭委托）。

仓库没有浏览器，所以用 `createEventGraph()` 实现了一个最小事件树（父子节点、分阶段监听器、`stopPropagation` / `stopImmediatePropagation`，按三段顺序触发并记录 `fired` 轨迹），再用 `createContextMenuGraph({ items, onAction, onClose })` 搭出 `document → menu → item:*`（外加菜单外的 `outside` 节点）的标准接线。测试断言：

- 点 `item:delete`：接线日志相位序列是 `['capture'(文档判定 inside), 'target'(项动作)]`，`isOpen()` 仍为 `true`，`onClose` 不被调用，文档冒泡监听不触发；
- 点 `outside`：相位序列含捕获关闭动作与文档冒泡，`isOpen()` 变 `false`，`onClose('outside')` 被调用；
- 点菜单空白根 `menu`：判定内部，不关。

不依赖事件树的纯顺序判定是 `clickPlan({ target, item, stopOnItem })`，返回每一段监听器的动作计划与 `{ closed, reason, action, order }`。

## 结论六：二次确认写明条数，未确认零删除

三起误删后加的确认是最后一道闸门。`deleteConfirmSpec(context)` 产出危险确认规格：`confirm.label` 为 `删除 N 项`（无选择时为 `删除`）、`tone: 'danger'`，取消为「取消」中性色，`defaultAction` 与 `initialFocus` 都落在 `cancel`——回车不会误触删除。`auditDeleteConfirm(spec)` 把失效写法列成问题：`missing_danger_tone`、`cancel_danger_tone`、`ambiguous_labels`（同名 / 互相包含 / 「确认·取消」代词式）、`count_missing_from_label`、`unsafe_default`、`focus_on_danger`。`executeDelete({ confirmed, count, selectionIds, log })` 在 `confirmed !== true` 时返回 `unconfirmed` 且 `deleted: 0`，确认后按选择条数删除并逐条写日志。

## 结论七：同一份点击重放两次给同样的菜单项

`replay(events, { items, view, menuSize })` 是纯状态机，事件为 `open` / `keydown` / `document-click` / `item-click` / `confirm` / `close`；所有状态（开关、`place` 结果、原始下标光标、构建出的菜单文案、待确认规格、删除日志）都是本次调用的局部变量，不读写模块级状态。每一步在 `trace` 里记录 `ok` / `reason` / 光标 / 文案 / 条数。

- 叙事全链路（右下角打开带 3 个选择 → 五次下方向键到第五行删除 → 点删除出「删除 3 项」确认 → 确认）跑两遍，`deepEqual(trace1, trace2)` 与 `deepEqual(final1, final2)` 成立；
- 「点外部关闭 → 再点项」的事件序列里，第二项轨迹是 `menu_closed`、不产生动作——顺序由事件流和状态共同保证；
- 确认取消不删除、菜单仍在；未确认的 `confirm` 事件返回 `no_pending_confirm`。

做不到两次一致，说明渲染读取了上一次打开残留的状态；本模块的构建与导航全部从传入的原始列表和上下文现算。

## 量化：隐藏项还是置灰，各算一次误点率和可用性

仿真把「用户按记忆中的第五行点击」建模为配对试验：每一轮用确定性种子生成同一份菜单上下文（10 个规范项，删除固定在第五行且始终可用，其余每项以 0.35 概率被业务禁用）和同一次瞄准抖动（-1 / 0 / +1 行概率 8% / 84% / 8%），然后分别用 `gray`（禁用置灰保位）与 `hide-disabled`（禁用直接移除）两种布局映射落点。落点分五类：`hit`（命中删除）、`misclick`（触发普通错误项）、`misdelete`（触发危险项）、`blocked`（点到置灰项，安全无响应）、`miss`（落点超出变短的菜单）。

口径：`misclickRate = (misclick + misdelete) / trials`；`usability = hitRate / (hitRate + misclickRate)`，即排除「置灰 / 行外」这类无副作用、可修正的安全落空后，用户最终做对的比例；`correctionPerClick = (blocked + miss) / trials` 是每次记忆点击平均要补的修正次数。随机数用带种子的 `mulberry32`，同种子结果逐位可复现。

`node contextmenu/sim/compare-strategies.mjs`（20000 轮、种子 20261208）的结果：

**含瞄准抖动的真实模型**

| 策略 | 首次命中率 | 误点率 | 其中误触危险项 | 置灰落空 | 行外 miss | 可用性 | 平均修正点击 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 置灰保位 `gray` | 83.97% | 10.33% | 0.00% | 5.71% | 0.00% | **0.8905** | 0.0571 |
| 隐藏禁用 `hide-disabled` | 18.19% | **75.94%** | **5.43%** | 0.00% | 5.87% | **0.1932** | 0.0587 |

**纯记忆口径（jitter=0，精确点在记住的第五行，只隔离布局错位）**

| 策略 | 首次命中率 | 误点率 | 其中误触危险项 | 行外 miss | 可用性 |
| --- | --- | --- | --- | --- | --- |
| 置灰保位 `gray` | **100.00%** | **0.00%** | 0.00% | 0.00% | **1.0000** |
| 隐藏禁用 `hide-disabled` | 17.93% | **76.87%** | 5.18% | 5.20% | **0.1891** |

读法：

- 置灰方案在零噪声核心里行位映射完全保持（第五行永远是删除）；含抖动时残留的 10.33% 误点是 ±1 行运动抖动落到相邻可点项，属于任何布局都有的瞄准误差，由菜单的视觉目标和二次确认继续兜底。
- 隐藏方案的错误是结构性的：即便用户瞄得分毫不差，按记忆点第五行也有 76.87% 命中错误项，其中约 5.18% 落到菜单里的另一个危险项（仿真中的「彻底删除」）——这正是「错位 → 误删」的量化形态；另有 5.20% 的轮次菜单被删得不足五行，点击落到行外。
- 两种口径下置灰的可用性都显著更高（0.89 vs 0.19；纯记忆 1.00 vs 0.19）。结论与叙事一致：**禁用项置灰保位，只有业务上真的不该出现的项才隐藏**；再叠加写明条数的二次确认，误删率被压到接近零。

仿真参数（轮数、种子、禁用概率、抖动分布、记忆行、目标 id、菜单列表）都可通过 `compareStrategies(options)` 传入；`compareStrategies` 的两次同参调用 `deepEqual` 成立，测试里还断言了率之和恒等、gray 的纯记忆误点率为 0、以及 `gray.misclickRate < hide.misclickRate`。

## API

```js
import {
  // 定位
  place, defaultMenuSize,
  // 项状态与渲染行
  isHiddenItem, isDisabledItem, isNavigableItem, items,
  layoutRows, buildRows, indexMap,
  // 键盘
  navigableIndexes, firstNavigable, lastNavigable, move, handleKey,
  // 选择上下文与菜单构建
  normalizeSelection, selectionSize, formatDeleteLabel, deleteLabel,
  isDeleteEntry, DEFAULT_ITEMS, buildContextMenu, buildMenu, createContextMenu,
  // 确认与执行
  deleteConfirmSpec, auditDeleteConfirm, executeDelete, close,
  // 事件流
  createEventGraph, createContextMenuGraph, clickPlan,
  // 重放
  replay,
  // 量化
  mulberry32, STRATEGIES, evaluateClick, compareStrategies, simulateStrategy,
  METRICS,
} from './src/contextmenu.mjs';
```

| 函数 | 输入 | 输出（关键字段） |
| --- | --- | --- |
| `place` | `(x, y, size, view)` | `{ left, top, flippedX, flippedY }` |
| `items` | `list` | 全量装饰列表（每项加 `clickable`，不删项） |
| `layoutRows` | `(list, strategy='gray')` | 渲染行 `[{ …item, originalIndex, rowIndex, grayed, clickable }]` |
| `buildRows` | `list` | `layoutRows(list, 'gray')` |
| `indexMap` | `(list, strategy?)` | `{ rowToOriginal, originalToRow }` |
| `move` | `(list, index, dir)` | `{ index }`（原始下标，无可导航项时 `-1`） |
| `handleKey` | `(list, cursor, key)` | `{ index, activate?, close?, reason? }` |
| `buildContextMenu` | `(list, context?)` | `{ items, rows, selectionIds, selectionSize, deleteItem }` |
| `formatDeleteLabel` | `(count, style?)` | `'删除选中的 N 项'` / `'删除 N 项'` / `'删除（N）'` / `'删除'` |
| `deleteConfirmSpec` | `(context?)` | `{ title, message, count, confirm, cancel, defaultAction, initialFocus }` |
| `auditDeleteConfirm` | `spec` | 问题码 `string[]`（空数组 = 通过） |
| `executeDelete` | `({ confirmed, count, selectionIds, log })` | `{ ok, reason, deleted, log, entry }` |
| `close` | `reason` | `{ closed: boolean }`（outside/esc/scroll/blur） |
| `createEventGraph` | — | `{ addNode, on, dispatch }` 三段事件模型 |
| `createContextMenuGraph` | `({ items, onAction, onClose })` | `{ graph, log, itemNodes, isOpen, click }` |
| `clickPlan` | `({ target, menuRoot, item, stopOnItem })` | `{ closed, reason, action, order }` |
| `replay` | `(events, options?)` | `{ trace[], final }`（纯确定性） |
| `evaluateClick` | `(list, strategy, { rememberedRow, jitter, targetId })` | `{ outcome: hit/misclick/misdelete/blocked/miss, originalIndex, rowId }` |
| `compareStrategies` | `(options?)` | `{ seed, trials, params, strategies, exactMemory, delta, conclusion }` |
| `simulateStrategy` | `(options?)` | 单策略汇总指标 |
| `METRICS` | — | 结论常量（规则名、种子、轮数），`Object.freeze` |
