# lifecycle

应用生命周期的三类引用计数：`window`（每个窗口一个 token）、`tray`（托盘常驻一个 token，菜单「退出」时释放）、`task`（每个后台任务一个 token）。

```js
import { createLifecycle } from './src/lifecycle.mjs'
import { createWindowManager } from '../window/src/window.mjs'

const lc = createLifecycle({ onExit: () => app.quit() })
const wm = lc.attachWindowManager(createWindowManager())
wm.open('main', () => createMainWindow())   // W +1
wm.open('child', () => createChildWindow()) // W +1
wm.close('main')                            // W -1，子窗口还在 → 不退
const trayToken = lc.retain('tray')         // 托盘常驻
// 托盘菜单「退出」：
trayToken.release()                         // 或 lc.quit() 释放全部
// 后台任务：const t = lc.retain('task'); download.on('done', () => t.release())
```

退出条件：`W + T + B === 0`（三类都是独立否决项，单位权重由该条件直接导出）。
重复释放同一 token 会抛 `LifecycleError`，避免 close 事件双发把计数减穿。

粒度选择的仿真证据见 `../bench/lifecycle-sim.mjs` 与 `../artifacts/lifecycle-sim.json`：
30 万条随机会话轨迹中类内 token 模型退出时机 0 错误；朴素「主窗口 closed 即 quit」
在 88.8% 的主窗口关闭时刻仍有其它引用存活；注入重复 close 时粗计数器 100% 被减穿为负。

`node --test` 跑自检。
