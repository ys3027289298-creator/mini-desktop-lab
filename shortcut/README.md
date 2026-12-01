# shortcut

桌面端快捷键模块：解析/归一化/平台映射、应用内注册表，以及一套带返回值检查、
冲突兜底、系统保留排除和数量预算的全局快捷键策略层。

```bash
node --test shortcut/test/          # 全部自检（含基线 16 例与策略层 27 例）
npm test                            # 仓库全部模块的自检（249 例）
node shortcut/demo.mjs              # 端到端演示 + 15 项自检，失败时退出码非 0
```

演示会把结构化证据写到 `artifacts/shortcut-policy-report.json`。

## 两套机制，先分清

| | 应用内快捷键 `scope: 'app'` | 全局快捷键 `scope: 'global'` |
| --- | --- | --- |
| 生效时机 | 窗口聚焦时，由页面键盘事件分发 | 系统原生注册，窗口失焦也生效 |
| 作用范围 | 本进程 | 全系统，与系统/其它软件共享组合空间 |
| 冲突概率 | 低（只在本窗口内） | 高（任何软件都可能已占用） |
| 注册方式 | `createRegistry()`，纯内存，不会原生失败 | `createGlobalRegistrar()`，必须检查原生注册返回值 |
| 数量约束 | 无 | 受 1% 相撞容忍度反解出的上限约束，尽量少 |

用户反馈的 `Ctrl+Shift+S`（保存）属于**应用内**动作：窗口聚焦时键盘事件一定
能收到，本不该走全局注册。之前的问题是把它放进全局注册链路，而全局注册返回
失败（组合被系统或别的软件占用）时代码没检查返回值、误以为注册成功，于是按键
没有任何反应。修复后保存键走应用内链路；全局链路只留给极少数需要失焦响应的
动作（如显示/隐藏窗口、快速唤起）。

## 快速用法

```js
import { createShortcutManager } from './src/shortcut.mjs';

const manager = createShortcutManager({
  // 已占用组合表（系统探针 + 其它软件），写法随意：大小写/别名/顺序都归一
  occupied: ['Ctrl+Shift+S', 'Ctrl+Alt+P'],
  // 注册兜底/排除等用户可见事件，接到 UI 的 Toast
  onNotice: (n) => showToast(n.message),
  // 所有备选都失败时，接到“请重新绑定快捷键”的设置对话框
  onPromptUser: (p) => openShortcutSettings(p.requested),
});

// 保存：应用内。即使 Ctrl+Shift+S 在全局占用表里，也不影响窗口内触发。
manager.register({ accel: 'Ctrl+Shift+S', handler: saveDocument, scope: 'app' });
// 窗口键盘事件入口（DOM 风格事件对象）；只有应用内注册表会被分发。
window.addEventListener('keydown', (e) => manager.handleKeyEvent(e));

// 显示/隐藏窗口：全局。首选被占用时自动换确定性备选，并通过 onNotice 告知用户。
const r = manager.register({ accel: 'Ctrl+Alt+P', handler: toggleWindow, scope: 'global' });
if (!r.ok) { /* r.reason: reserved | global-limit | unavailable | invalid ... */ }
// r.ok 且 r.rebound === true 时，实际注册的是 r.key（例如 alt+ctrl+shift+p）。
```

不使用统一管理器时，也可以直接用 `createRegistry()`（应用内）和
`createGlobalRegistrar()`（全局）。

## 注册失败的兜底约定

全局注册器对注入的后端契约做兼容：后端 `register(key, handler)` 可以返回
Electron 风格的布尔值（`false` 即失败），也可以返回 `{ ok: false, reason }`。
注册流程严格检查返回值，绝不默认成功：

1. `canonical(accel)` 解析失败 → `{ ok:false, reason:'invalid' }`；处理器不是函数
   → `reason:'no-handler'`；本管理器已注册同组合 → `reason:'conflict'`。
2. 命中系统保留名单（或后端此前告知过保留）→ 直接返回 `reason:'reserved'`，
   **一次后端调用都不发**，也不重试。
3. 数量超过预算上限 → `reason:'global-limit'`，提示把动作改为应用内。
4. 依次尝试「首选 + 确定性备选」。每个组合只注册一次；首选失败原因记入
   `firstFailure`，成功在备选上时返回 `{ ok:true, rebound:true, key, requested, tried }`
   并发出 `rebound` 通知（用户提示实际生效的组合）。
5. 全部候选失败 → `{ ok:false, reason:'unavailable', tried, lastFailure, prompt }`，
   并调用 `onPromptUser(prompt)` 让 UI 引导用户手动改键。

后端模拟实现 `createTableBackend({ occupied, reserved, failAlways })` 用占用表
复现系统/其它软件的占用与保留，便于自检和演示；真实接入时把它换成
`globalShortcut.register(toPlatform(key, platform), handler)` 的适配器即可
（平台修饰键映射继续用 `toPlatform`：macOS 上 ctrl→meta，Linux/Windows 上
meta→ctrl）。

## 系统保留组合

`DEFAULT_RESERVED_ACCELERATORS` 收录注册必然失败的系统级组合，例如切输入法的
`ctrl+space`、`meta+space`（Super+Space；macOS 的 Ctrl+Space 经平台映射后也是
`meta+space`），以及 `ctrl+alt+delete`、`meta+l/r/e/d` 等系统 Shell 热键，
原因见 `RESERVED_REASONS`。这些组合在候选生成阶段就被
`availableCombinations` 滤掉；运行时后端新报告的 `reserved` 也会被学习进
排除表，后续直接前置排除。

## 确定性

`availableCombinations(occupied, { reserved, candidates })` 是纯函数：先把占用表、
保留表和候选宇宙全部归一为 canonical 集合，再过滤并按 canonical 字典序排序。
同一份占用表重算任意次结果相同；乱序、大小写、别名（`Control`/`Cmd`/`Super`
等）的等价表也得到同一结果。备选排序 `rankFallbacks` 同样无随机：同主键优先、
少删请求修饰键优先、新增修饰键按 ctrl/alt/shift/meta 的安全顺序、最后字典序
兜底，因此兜底选中的组合可复现（例如 `Ctrl+Alt+P` 被占用时确定性地落到
`alt+ctrl+shift+p`）。

## 全局快捷键数量上限

设单个全局快捷键撞上已占用组合表的概率为 p（p ≈ 候选宇宙中被占用的比例）。
按题目给定的线性关系，n 个全局快捷键「撞上一个」的概率约为 n·p。容忍度
ε = 1%（`COLLISION_TOLERANCE`），令 n·p ≤ ε 反解：

```
n_max = floor(ε / p)
```

对应 `maxGlobalShortcuts({ collisionProbability: p, tolerance: 0.01 })`；
`budgetGlobalShortcuts({ occupied, candidates })` 直接从占用表密度算出
`p`、`limit`（线性）与 `limitExact`（精确模型 `1-(1-p)^n` 反解）。

参考数值（ε=1%）：

| 单键相撞概率 p | 线性上限 n_max | 精确模型上限 | 两解析偏差 |
| --- | --- | --- | --- |
| 0.01 | 1 | 1 | 0.000% |
| 0.005 | 2 | 2 | 0.251% |
| 0.002 | 5 | 5 | 0.401% |
| 0.001 | 10 | 10 | 0.451% |
| 2/735 ≈ 0.00272（演示占用表） | 3 | 3 | < 0.5% |

线性近似与精确模型在 ε=1% 工作区间的相对偏差远小于两成（测试与 demo 都逐档
断言 `errorPct <= 20`）。占用越多 p 越大、上限越小；p=0（无占用）时上限为
`Infinity`。注册器在 `enforceLimit`（默认开启）下对超过上限的新全局动作返回
`global-limit`，把用户引导回应用内链路。

## 导出清单

- 解析与归一：`parseAccelerator`、`canonical`、`toPlatform`
- 应用内注册表：`createRegistry`
- 表格与候选：`normalizeAcceleratorTable`、`enumerateCombinations`、
  `availableCombinations`、`rankFallbacks`、`pickFallback`、`isReserved`、
  `DEFAULT_KEY_POOL`、`DEFAULT_MODIFIER_SETS`、`DEFAULT_RESERVED_ACCELERATORS`、
  `RESERVED_REASONS`
- 数量预算：`COLLISION_TOLERANCE`、`collisionRiskLinear`、`collisionRiskExact`、
  `maxGlobalShortcuts`、`maxGlobalShortcutsExact`、`budgetGlobalShortcuts`
- 注册与编排：`createTableBackend`、`createGlobalRegistrar`、
  `createShortcutManager`、`keyEventToAccelerator`
