# grid

看板卡片的网格布局。`node --test` 跑自检，`node grid/demo-layout.mjs` 看换显示器的完整修复演示。

## 解决的问题

用户换显示器 / 拖动窗口跨屏后看板全乱，事故链与对应实现：

1. **绝对坐标的含义随列数变化**：列数由窗口宽度算出（`columns(width)`），窗口变宽列数变多，旧的绝对行列坐标语义改变（第二列的卡可能落到第三列）。
   → 持久化改为**相对位置**：`rx = col / colsOld`、`rw = span / colsOld`，渲染时按当前列数投影 `col = floor(rx * colsNew)`。题目原式「列号 = 绝对位置 / 列数 取整」对应 `columnFromAbsolute(abs, cols)`。
2. **相对投影后可能重叠**：`collides(a, b)` 检测行列重叠；`resolve(items)` 按稳定顺序把后放的卡逐行下推到不冲突。
3. **下推后总高超过一屏、出现滚动条**：`planDashboard()` 用 `maxRows`（或由 `height` 经 `rowsForHeight()` 反推）限制行数；超行时先压缩**可缩放卡片**（`isScalable()`：chart/graph/… 可缩，list/table/… 不可缩），仍超行则按 `frequency` 从低到高保留（`retainByFrequency()`），被隐藏的卡只从布局移除、存储保留。
4. **窗口跨多屏按哪块屏算列数**：`screenByArea(window, screens)` 选与窗口**重叠面积最大**的屏（并列取第一块，全不重叠退回中心归属）；`columnsForWindow()` 用该屏宽度算列数。
5. **只在窗口尺寸变化时重排会漏掉跨屏拖动**：`relayoutReason(prev, next)` 同时比较列数与面积主导屏，宽高不变但主导屏变化时返回 `'screen'` 原因。

所有函数纯函数、无随机无时钟，同一串缩放/拖拽上下文经 `replayDashboard()` 重放两次，`dashboardSnapshot()` 逐字段一致。

## 主要导出

| 函数 | 作用 |
| --- | --- |
| `columns(width, opts)` | 按宽度算列数（旧有，行为不变） |
| `positionAt(index, cols, opts)` | 一维槽位 → `{x,y,col,row}`（旧有） |
| `collides(a, b)` / `resolve(items, opts)` / `clamp(item, cols)` | 碰撞、下推重排、越界夹回（旧有） |
| `columnFromAbsolute(abs, cols)` | 原式 `floor(abs / cols)` |
| `toRelativeX/toRelativeSpan`、`fromRelativeX/fromRelativeSpan` | 绝对列/跨度 ↔ 相对分数 |
| `toRelativeCard/toRelativeLayout`、`projectCard/projectLayout` | 旧存储迁移与当前网格投影 |
| `collisionPairs/hasCollision`、`resolveCollisions` | 碰撞查询 |
| `rowsForHeight/heightForRows/usedRows/boardHeight` | 行预算几何 |
| `isScalable`、`frequencyOf/rankByFrequency/retainByFrequency` | 可缩放判定与频率保留 |
| `compactCard/scaleCard/fitHeight/fitToRows` | 压缩卡片与行数适配 |
| `overlapArea/screenByArea/columnsForWindow` | 多屏面积选屏与列数 |
| `layoutContext/relayoutReason/shouldRelayout` | 重排触发判定 |
| `planDashboard(stored, options)` | 一条龙管线，返回 `{cols, cards, hiddenIds, shrunk, rowsUsed, maxRows, fits, strategy, ...}` |
| `replayDashboard/dashboardSnapshot` | 确定性回放与快照 |

`planDashboard` 常用选项：`cols`（显式列数）、`width`、`height`（视口高，反推 maxRows）、`maxRows`、`window`+`screens`（多屏面积选屏）、`cellHeight/gap/minWidth`、`frequency` 字段名见 `frequencyOf`、卡片用 `kind`/`scalable` 声明可缩放性。
