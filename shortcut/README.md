# shortcut

桌面端快捷键模块：解析/归一化、**平台标准修饰键映射表**、应用内注册表、
与菜单解耦的**独立快捷键表**、跨来源冲突收敛、焦点判定、危险度分级、
可用组合容量模型、单一动作状态源与确定性序列重放。

```bash
npm test                       # 仓库全部模块自检（330 例）
node --test shortcut/test/     # 本模块基线 + 解耦层自检（48 例）
node shortcut/demo.mjs         # 端到端故事 + 18 项自检，失败退出码非 0
```

演示会把结构化证据写到 `artifacts/shortcut-decouple-report.json`。

## 故障与设计结论

用户反馈「保存快捷键不好使，但点菜单能用」。排查链路：菜单在窗口未聚焦/
状态过期时被置灰（`enabled: false`），而旧实现把快捷键绑定在菜单项上，
分发前以菜单项启用状态为闸门——菜单一灰，快捷键就被压制；菜单点击走动作
直连，所以仍然可用。结论是**快捷键的注册与分发不能依赖菜单项的可用性**，
但菜单与快捷键的「动作是否可用」必须来自同一个状态源。

### 结论一：注册方式 —— 独立快捷键表（唯一权威），菜单派生

两种绑定方式按「冲突数 + 维护成本」各算一次并排序（`compareBindingStrategies`，
6 个动作的固定场景，权重透明：编辑点 1 / 同步链 3 / 耦合点 1）：

| 方式 | 未决冲突 | 维护成本 | 编辑点 | 同步链 | 与菜单状态耦合点 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A. 写在菜单项定义里（旧） | 0（本场景） | 12 | 6 | 0 | 6 |
| B0. 菜单 + 独立表各写一份（过渡态） | **6（跨源重复）** | 36 | 12 | 6 | 6 |
| **B. 独立表为唯一权威，菜单派生（选用）** | **0** | **6** | 6 | **0** | **0** |

- 内联简单，但分发挂在菜单 `enabled` 链路上——正是本次故障的耦合点。
- 「解耦但两处各维护一份」会让同一组合被菜单和表各注册一次，系统只响应
  一个：`findRegistrationConflicts` 能检出全部跨源重复，`unifyBindings`
  收敛为「每个 canonical 键只注册一次」的计划（表为权威，菜单同键条目进入
  `superseded`），再经 `createHotkeyBackend` 验证：朴素双注册下表的 6 次
  注册全部返回 `occupied`，统一计划 6 次全部成功。
- 菜单不再自带权威绑定：`menu/buildMenuFromBindings` 与
  `menu/applyActionState` 从 `createShortcutSystem` 的表和状态派生
  `accel` 显示与 `enabled`。

### 结论二：平台映射规则 —— 平台标准修饰键表，不做字符串替换

`PLATFORM_STANDARD_MODIFIER` 定义每个平台的标准主修饰角色：

| 平台 | 标准主键 canonical | 显示标签 | `Ctrl+S` 映射结果 | `Ctrl+Shift+S` |
| --- | --- | --- | --- | --- |
| darwin (macOS) | `meta` | `Cmd`（alt 显示 Option） | `Cmd+S` / 注册键 `meta+s` | `Cmd+Shift+S` |
| win32 | `ctrl` | `Ctrl`（meta 显示 Win） | `Ctrl+S` / `ctrl+s` | `Ctrl+Shift+S` |
| linux | `ctrl` | `Ctrl`（meta 显示 Super） | `Ctrl+S` / `ctrl+s` | `Ctrl+Shift+S` |

配置里的 `Ctrl` 是平台中立的「主修饰角色」；`toPlatform` / `platformCanonical`
把 `ctrl` 与 `meta` 角色统一归一到目标平台标准键，`formatAccelerator` 再按
平台惯用顺序输出标签。别名（`Control`/`Command`/`Cmd`/`Super`/`Win`）、
大小写、修饰键顺序、去重都由 `parseAccelerator` 处理。旧写法
`accel.replace('Ctrl', 'Cmd')` 对 `'Control+S'` 原样返回（认不出别名），
且无法保证组合顺序与去重——demo 里有正反对照。菜单 `buildMenu` 已改为
调用 `formatAccelerator`，不再自行 replace。

### 结论三：焦点判定 —— 作用域分级 + 前台门控

两套机制的取舍与危险度分级：

| | `scope: 'app'` 应用内 | `scope: 'global'` 全局 |
| --- | --- | --- |
| 生效时机 | 窗口聚焦时经键盘事件/注册表分发 | 系统级注册，失焦也生效 |
| 焦点门 | `state.context.focused === false` → `{reason:'not-focused'}`，不调处理函数 | 不做焦点门（这正是全局的语义） |
| 冲突概率 | 低（仅本窗口） | 高（与系统/其它应用共享组合空间） |
| 允许的危险度 | safe / dangerous 均可 | **仅 safe**；dangerous 申请全局返回 `dangerous-global`，`resolveScope` 也会把误标强制收回 app |

保存、撤销这类无害动作可以放全局；删除这类危险动作只在应用内，后台按到
Delete 也不会触发。demo 的后台重放：`Ctrl+S / Ctrl+Z / Delete` 全部
`not-focused`、调用日志为空；而全局 `Ctrl+Alt+W` 在后台正常触发。

### 单一状态源

`createActionState(records, { canDo, focused, documentOpen })` 是动作可用性
的唯一事实源：菜单视图调 `state.isEnabled(id)`，分发器调同一个
`state.derive(id)`。文档关闭时 `canDo` 判定 save 不可用 →
`buildMenuFromBindings`/`applyActionState` 产出的菜单 `enabled:false`，
同时 `trigger('Ctrl+S')` 返回 `{fired:false, reason:'disabled'}` 且处理
函数不调用——「菜单灰着但快捷键能按」的矛盾在结构上不可能发生。

### 容量式子与冲突概率

`capacityReport(occupied, { candidates, platform, reserved })` 先把占用表
归一到候选宇宙（默认 36 主键 × 11 修饰集 = 396 个候选，确定性排序），再按题
目式子计数：

```
可用数 = 候选组合数 − 系统与其它应用已占用组合数   （再减系统保留）
占用密度 p = 占用数 / 候选数；差（可用数）越小 → p 越大 → 冲突概率越高
```

demo 场景：20 条占用记录（含 2 条别名/大小写重复）归一为 18 个不同组合，
`396 − 18 = 378`，`p ≈ 0.0455`。另用 `collisionModels(n,p)` 对照线性近似
`n·p` 与精确模型 `1-(1-p)^n`，在 p∈[0.002,0.05]、n=3 各档相对偏差
≤ 5.2%，满足「误差不超过两成」。所有计数函数都是纯函数，同一份表重算任意
次结果相同。

### 确定性重放

`system.replay(sequence)` 接受快捷键字符串或 DOM 风格事件对象，返回逐事件
响应与调用日志。响应是纯判定结果（不含计数/时间/随机），因此：

- 同一序列在两个同构系统上重放：`responses` 与 `calls` 分别 deepEqual；
- 同一系统重放两次：`responses` deepEqual。

demo 第 7 节与 `shortcut-decoupled.test.mjs` 都断言了这一点。

## 导出清单

- 解析/归一/平台：`parseAccelerator`、`canonical`、`composeCanonical`、
  `MOD_ALIAS`（内部）、`PLATFORM_STANDARD_MODIFIER`、`platformModifierTable`、
  `toPlatform`、`platformCanonical`、`formatAccelerator`、`keyEventToAccelerator`
- 基线注册表：`createRegistry`
- 策略与表：`SCOPE_APP/GLOBAL`、`DANGER_SAFE/DANGEROUS`、
  `scopeAllowedForDanger`、`resolveScope`、`normalizeAction`、`createBindingTable`
- 容量：`DEFAULT_KEY_POOL`、`DEFAULT_MODIFIER_SETS`、`enumerateCandidateCombinations`、
  `capacityCounts`、`conflictRiskFromGap`、`collisionModels`、`capacityReport`
- 冲突与收敛：`collectMenuBindings`、`collectTableBindings`、
  `findRegistrationConflicts`、`unifyBindings`、`createHotkeyBackend`
- 方案对照：`BINDING_COST_WEIGHTS`、`compareBindingStrategies`
- 状态与系统：`createActionState`、`createShortcutSystem`
- 菜单侧派生视图见 `menu/src/menu.mjs`：`buildMenuFromBindings`、
  `applyActionState`、`syncMenuAccelerators`（`buildMenu` 已改用平台表）

## 测试

- `shortcut/test/shortcut.test.mjs`：基线 16 例（解析、归一、平台映射、注册表）
- `shortcut/test/shortcut-decoupled.test.mjs`：解耦层 32 例
- `menu/test/menu.test.mjs`：基线 11 例
- `menu/test/menu-decoupled.test.mjs`：菜单派生视图与单一状态源集成 7 例
