
## 快捷键：一次误触删掉当天草稿

用户按下 `Ctrl+Shift+D` 想切换主题，结果当天的草稿被全部清空。事后回看：
这组键同时注册给了「切换主题」和「清空今日草稿」，注册时没有冲突检查，
后注册者静默覆盖先注册者；界面上两条快捷键提示都还在，用户没有理由怀疑。

事故链条可以拆成六环，每一环都在 `shortcut/src/shortcut.mjs` 有了对应的检查。
`hotkey` 模块保留为最小匹配原语（`parse` / `matches` / `conflicts` / `reserved`），
完整注册策略在新注册表 `createShortcutRegistry` 里。

```bash
node --test shortcut/test/        # 基线 16 例 + 防冲突/防误触 33 例（49 例）
node shortcut/demo-safety.mjs     # 端到端故事 + 21 项自检，失败退出码非 0
```

演示证据写到 `artifacts/hotkey-safety-report.json`；系统保留清单在
`artifacts/reserved-hotkeys.json`，演示按平台与版本加载它。

### 1. 注册唯一性：同一组合键在注册表里只能出现一次

式子写成 **`∀ combo ∈ Registry : count(combo) ≤ 1`**。注册是前置校验，不是事后覆盖：

```
register(action):
  key = platformCanonical(action.accel, platform)
  if byKey.has(key):  reject 'conflict'，返回 existing.id / existing.label
  else:               byKey.set(key, action.id); records.set(action.id, action)
```

演示第 1 节先复现旧链路：一个不做检查的注册表连续注册两次，第二次把第一次
无声覆盖，按一次键 `主题 0 次 / 草稿 1 次`。第 2 节用新注册表注册同样两条：

```
草稿注册：ok=false reason=conflict
提示：组合键 “Ctrl+Shift+D” 已被「切换主题」占用，未注册。
可见快捷键：[["theme.toggle","Ctrl+Shift+D"]]   # 被拒那条不显示
```

被拒的注册不会进入注册表，界面只显示真正注册成功的快捷键；`visibleAccelerators()`
按注册表返回，所以「两条提示都还在」在结构上不可能发生（基线 `createRegistry`
已能挡住第二次注册，但它只返回一个没有名字的 `existing`，也没有后续几层检查）。

### 2. 系统保留清单：本地配置、按平台分段、版本感知、后台加载

有些组合被操作系统占用，注册了也收不到（输入法切换、任务切换、截图……），
这份清单随系统版本变化，不能写死在代码里。做法：

- **存在本地配置**：`artifacts/reserved-hotkeys.json`，结构为 `common` +
  `platforms.{win32,darwin,linux}`；条目可带 `since`/`until`（含端）与 `note`。
- **按平台筛选**：缺失的平台只取 `common`，绝不回退到别的平台条目。
- **版本感知**：`versionInRange` 拿当前系统版本比对 `since`/`until`；版本号解析
  不了时**保守纳入**（fail closed）——宁可不抢键，也不能把系统组合当成可用。
- **启动时后台加载**：`createReservedLoader(...).start()` 立即返回，状态
  `loading → ready/failed`。注册时若还在 `loading`，返回 `reserved-pending`
  （暂缓注册），避免抢在清单落地前占住系统组合；加载失败则降级为「无保留清单」
  继续工作，注册结果带 `warning: reserved-list-unavailable`。

演示实测：linux@6.12 适用 6 条；`Ctrl+Alt+Shift+D` 的条目带 `until: 6.5`，
6.12 上被剔除、6.4 上仍在；`Ctrl+Space` 注册返回 `system-reserved`，
提示写明「输入法切换」。win32 加载「进行中」时注册 `Win+L` 得到
`reserved-pending`，加载完成后同一注册得到 `system-reserved`。

### 3. 用户改键：实时校验，冲突必须指名对方功能

用户把某个功能改到与别的功能相同的组合，旧实现没有校验，保存按钮照样能点，
保存成功之后才发现不生效。现在改键对话框每敲一个组合就调 `validateRebind`：

```
与「切换主题」冲突：Ctrl+Shift+D 已占用。          # 不是只说“冲突”
组合键 “Ctrl+Space” 被系统保留（输入法切换），不能注册。
```

保存按钮的可用态与校验同源：`canSaveRebind(id, accel) === validateRebind(id, accel).ok`，
不存在「按钮能点但保存后不生效」。`rebind` 提交时再校验一次，不通过就**保留旧键**，
注册表不被破坏（演示与测试都断言 `getByAccel('Ctrl+S')` 仍是原动作）。

### 4. 误触防护：确认形态由操作的破坏性定出

删除这类不可撤销的操作不该和常用操作共用一组容易误触的单键组合。危险度分三档，
确认形态由危险度直接导出（`confirmationFor`）：

| danger | 含义 | 确认形态 |
| --- | --- | --- |
| `safe` | 无损 | 无需确认 |
| `destructive` | 可撤销（如删除文本块） | 二次确认 `confirm` |
| `irreversible` | 不可撤销（如清空当天草稿） | 按住更久，默认 800ms |
| 未知值 | — | 按 `irreversible` 处理（fail safe） |

另外**单键组合不允许绑危险动作**（`unsafe-single-key`）：`Delete`、`F5` 作为
`irreversible`/`destructive` 注册被拒，`F1` 作为 `safe` 可以。触发时按住时长不足
返回 `needs-hold` 且带 `requiredMs`，处理函数不调用。事故重演：误按 `Ctrl+Shift+D`
只换主题，草稿计数为 0。

### 5. 平台差异：配置按平台分开

同一个组合在三个平台含义不同。映射由「平台标准主修饰键表」定出
（`PLATFORM_STANDARD_MODIFIER`），配置按平台分段而不是一份通用配置：

| 平台 | 标准主修饰 canonical | `Ctrl+Shift+S` 显示 | 注册键 |
| --- | --- | --- | --- |
| darwin | `meta` | `Cmd+Shift+S` | `meta+shift+s` |
| win32 | `ctrl` | `Ctrl+Shift+S` | `ctrl+shift+s` |
| linux | `ctrl` | `Ctrl+Shift+S` | `ctrl+shift+s` |

配置里的 `Ctrl` 是平台中立的「主修饰角色」，`toPlatform`/`platformCanonical`
把它映射到各平台标准键；别名（`Control`/`Cmd`/`Super`/`Win`）、大小写、顺序、
去重都由解析器处理，不做字符串替换（`accel.replace('Ctrl','Cmd')` 认不出
`Control+S`，也无法保证顺序与去重）。

### 6. 无障碍：读屏占键不等于功能不可达

屏幕阅读器自己占用大量组合键，启用读屏后应用部分快捷键收不到。每个动作都有
**可搜索命令面板入口**；登记了菜单路径的再额外给**菜单入口**（`alternativesFor`）。
替代入口走同一处理函数、同一启用判定、同一确认形态（`invoke`）：
`needs-hold` 对菜单/面板同样生效，只是绕开了组合键捕获。演示里把主题切换改到
系统保留的 `Ctrl+Space` 被拒，但 `invoke('theme.toggle', { via: 'menu' })` 照常触发。

### 7. 作用域取舍：全局 vs 应用内，按两个指标各算一次

| | 应用内 `app` | 全局 `global` |
| --- | --- | --- |
| 可用性 | = 窗口聚焦比例（演示 0.75） | ≈ 1（失焦也可用） |
| 冲突面 | 0（只与本应用注册表比较） | 与系统保留 + 其它应用占用 + 内部重复比较 |
| 危险动作 | 允许 | **只允许 safe**，危险动作算半可用 |

`scopeMetrics` 分别算出两套指标的可用性与冲突面；`compareScopes` 按
「全局冲突面 ≤ 风险预算 且 可用性提升 ≥ 阈值」挑一条，否则选应用内。
演示场景 `save/theme/finding` 三条，其它应用占用 `Ctrl+F`：应用内
`可用性 0.75 / 冲突面 0`，全局 `可用性 1.00 / 冲突面 1`，预算内故选全局；
把预算收紧到 0.05% 后同一输入改判应用内。两条结论都用显式公式导出，
同一份输入重算两次 `fingerprint` 相同。

反例（本实现不做）：只在文档里列一份快捷键表，冲突全靠用户自己发现——
这正是事故里「两条提示都还在」的形态。

### 8. 确定性重放：同一组按键重放两次给同样的动作

响应的输入只有「组合键 + 是否聚焦 + 按住时长 + 是否已确认」，不含时间、随机数、
调用计数，所以 `replay(sequence)` 两次的结果逐项 `deepEqual`。演示序列
`Ctrl+Shift+D` / `Ctrl+Alt+Shift+D(100ms)` / `Ctrl+Alt+Shift+D(900ms)` / `Ctrl+Space`
两次都是 `触发:theme.toggle | 拒绝:needs-hold | 触发:draft.clear | 拒绝:unbound`。

### 9. 三个盯防点的解析值 vs 演示实测

误差定义为 `|实测 − 解析| / 解析`，解析值由输入直接导出，不含经验系数。
演示第 10 节跑固定场景：

| 盯防点 | 解析期望 | 演示实测 | 误差 |
| --- | ---: | ---: | ---: |
| 冲突检查（8 次注册含 3 次等义重复） | 拒绝 3 次 | 拒绝 3 次 | 0% |
| 保留清单（linux@6.12 适用条目） | 拦截 6 条 | 拦截 6 条 | 0% |
| 误触防护（单键危险 2 + 未确认 1 + 按住不足 1） | 拦截 4 次 | 拦截 4 次 | 0% |

三者都远低于两成；拦截时处理函数调用计数为 0。同一组按键重放两次响应逐项相同
（第 8 节）。

### 导出清单

- 解析与平台：`parseAccelerator`、`canonical`、`composeCanonical`、
  `PLATFORM_STANDARD_MODIFIER`、`platformModifierTable`、`toPlatform`、
  `platformCanonical`、`formatAccelerator`、`keyEventToAccelerator`
- 保留清单：`parseVersion`、`versionInRange`、`reservedFromConfig`、
  `loadReservedConfig`、`createReservedLoader`、`isReserved`
- 危险度：`DANGER_SAFE/DESTRUCTIVE/IRREVERSIBLE`、`normalizeDanger`、
  `confirmationFor`、`isSingleKey`、`DEFAULT_HOLD_MS`、`scopeAllowedForDanger`
- 无障碍：`alternativesFor`
- 注册表：`createShortcutRegistry`（`register`/`validateRebind`/`canSaveRebind`/
  `rebind`/`trigger`/`invoke`/`replay`/`visibleAccelerators`）、基线 `createRegistry`
- 作用域：`scopeMetrics`、`compareScopes`

### 测试

- `test/shortcut.test.mjs`：基线 16 例（解析、归一、平台映射、注册表）
- `test/shortcut-safety.test.mjs`：防冲突/保留清单/改键/误触/无障碍/作用域/重放 33 例
- `demo-safety.mjs`：24 项端到端自检 + 指标比对，证据写入
  `artifacts/hotkey-safety-report.json`
