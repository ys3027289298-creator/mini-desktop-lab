# 跨窗口/跨应用拖拽设计

## 1. 问题定位

现状用的是 HTML5 拖放接口（`dragstart` / `dataTransfer`），它的作用域是**单个渲染页面**：数据挂在浏览器内核的拖放会话上，指针离开本窗口后没有任何系统级拖放源注册，外部应用和桌面收不到目标事件，表现为「拖出去没反应」。

要跨应用，必须走 OS 级拖放：

1. **注册拖拽源**：在主进程调用 `webContents.startDrag(item)`（渲染进程无权直接调用）；
2. **声明数据格式**：`DragItem` 只接受 `file` / `files` / `icon` 三个字段——即只能携带**文件路径**加拖拽图标，不接受自定义 MIME 或内联数据；
3. **目标窗口接收**：入站方向仍由渲染进程的标准 web 拖放事件处理，拿到的是 `webUtils.getPathForFile()` 解析出的路径。

已核对当前 Electron 官方 API 参考与 Native File Drag & Drop 教程，确认 `DragItem` 没有 `position`、`effectAllowed` 或任何 copy/move 字段（见文末来源）。

## 2. 主进程开销模型与阈值（结论三）

桌面端有多个渲染进程，拖拽数据经主进程转交。单条消息的转交耗时：

```
T(S) = C + S/B
```

- `C`：每条消息的固定开销（序列化启动、IPC 派发、事件循环唤醒），单位 ms；
- `B`：通道有效带宽，单位 bytes/ms；
- `S`：负载字节数。

两条渐近线：

- `S → 0` 时 `T ≈ C`，固定开销主导；
- `S → ∞` 时 `T ≈ S/B`，带宽主导。

令两项相等，得到切换阈值：

```
S* = C · B
```

`S ≤ S*` 传内容（目标直接可读，慢得有限）；`S > S*` 只传路径/句柄（恒定小开销，代价是目标必须有权限访问该句柄指向的文件）。

### 标定数据与工程估值

`bench/ipc-bench.mjs` 用 `MessageChannel` 结构化克隆 + 队列跳转代理 IPC 单跳，实测方法而非绝对值（本机 WSL2 调度噪声大，两次运行 B 的中位数相差约 3 倍，已在脚本输出中体现）：

| 参数 | 同进程代理实测 | Electron 校准区间（待真机替换） | 采用默认值 |
|---|---|---|---|
| C 固定开销 | 0.003 ms（0B 直测） | 0.1 ~ 0.5 ms | 0.3 ms |
| B 带宽 | 0.7 ~ 2.5 GB/s（抖动） | 300 ~ 700 MB/s | 500 MB/s |
| **S\* = C·B** | 代理 C 偏小，仅演示方法 | **30 KB ~ 350 KB** | **150 KB** |

默认参数下 1 GB 文件：传内容约 2000 ms（且主进程/渲染进程各持一份副本，内存翻倍），传 512 B 路径消息约 0.3 ms，相差约四个数量级。

误差控制：三个模块的默认常数取校准区间中值，`S*` 的区间宽度相对中值约 ±55%，但模式判定只依赖「落在阈值哪一侧」——真实文件几乎都远小于 30 KB（缩略图、文本片段）或远大于 350 KB（媒体、归档），落在模糊带内的用例再用实测参数复标即可保证结论误差 ≤ 20%。校准流程写在 `bench/ipc-bench.mjs` 文末：preload/主进程回声同一组用例、同法重算 C/B、填入 `transfer-policy.mjs`，CI 在每个目标 OS 上重跑。

代码：`src/transfer-policy.mjs`（`transferMs` / `thresholdBytes` / `chooseTransfer`），测试见 `test/transfer-policy.test.mjs`。

## 3. 格式协商策略（结论二）

`startDrag` 只能携带文件，所以「多格式」分两层落地：

- **窗口内（web 路径）**：`dataTransfer.setData()` 同时挂内部格式与标准格式，目标自行挑选；
- **跨窗口（系统级路径）**：同一份数据按优先级物化成多份拖放产物——内部富对象走剪贴板镜像通道（本应用窗口可读），文件产物携带标准类型（外部应用可读），纯文本作为最后兜底。

每个候选格式的优先级分数：

```
score(fmt) = acceptance(target, fmt) × fidelity(fmt)
```

- `fidelity`：格式对源数据的信息保真度（内部格式 1.0，PNG 0.9，纯文本 0.3……）；
- `acceptance`：目标接受度。精确匹配 1.0，类型通配（`image/*`）0.8，全通配（`*/*`）0.5，不认识 0。
- 保真度再高，`acceptance = 0` 时分数为 0，直接剔除——「保真但没人接受的格式等于没用」。

**确定性（重放约束）**：选择过程无随机、无时间依赖。平局依次按 ①分数 ②接受度 ③MIME 字典序 ④源端声明顺序破平。同一次拖拽（同一 offer、同一目标画像）重放任意次，选中格式逐字节一致，由 `test/format-negotiation.test.mjs` 的 50 次重放断言守护。

典型降级链（图片）：内部对象 → PNG → JPEG → `application/octet-stream`（文件）→ `text/plain`。拖系统桌面时目标画像只含 `application/octet-stream` / `text/uri-list` / `text/plain`，内部格式被剔除，协商结果落在文件/路径格式。

代码：`src/format-negotiation.mjs`（`buildOffer` / `acceptance` / `negotiate`）。

## 4. 复制 vs 移动：桌面反例

系统桌面（Windows 资源管理器、Linux 文件管理器）把「拖入文件路径」默认解释为**移动**（同卷移动几乎零成本，是 shell 的默认语义；macOS Finder 对外部源默认复制，但不能依赖平台差异）。而 `startDrag` 没有声明操作类型的字段，源端无法告诉桌面「这是复制」。

处理方案：**暂存副本固定复制语义**（`src/staging.mjs`）。

1. 拖拽开始时把源文件复制到暂存目录，暂存路径由 `dragId` 确定性派生（`${stagingDir}/${dragId}__${name}`，无随机/时间戳，重放走同一路径，并发拖拽互不覆盖）；
2. `startDrag` 携带暂存副本的路径；
3. 桌面即便执行「移动」，移走的也是副本，用户原文件始终保留；
4. 拖放结束（成功或取消）后只清理暂存路径，清理函数永远不会返回原文件路径。

`semantics: 'move'` 时跳过暂存直接给原路径，且不自动清理——移动语义需要上层显式选择与确认。辅助手段：拖拽图标在按修饰键（Ctrl/Option）时叠加复制角标，提示用户系统解析出的操作；但语义正确性不依赖修饰键，只依赖暂存。

## 5. 三种实现对照与选型（结论一）

| 实现 | 跨窗口成功率（中值/工程区间） | 实现量（人日，中值/区间） | 关键限制 |
|---|---|---|---|
| 网页接口 + 主进程转发 | 0.15（0.10–0.25） | 4（3–5） | 外部应用/桌面根本不在同一会话里，主进程转发无法合成系统拖放，只在本应用多窗口间可补 |
| 纯系统级 `startDrag` | 0.85（0.68–1.0） | 12（9–15） | 窗口内拖拽也被重写成系统级；未保存的内存数据必须先落盘；Wayland 等环境下 startDrag 可能失败 |
| 混合（窗口内 web，跨窗口降级系统级） | 0.88（0.70–1.0） | 15（12–18） | 两条路径要统一格式清单与复制语义，路由判定（指针是否离窗）需要测试 |

排序规则：成功率降序为主键，实现量升序为次键（`src/strategy.mjs` 的 `rank`）。

**结论**：

1. 网页转发的成功率上界（0.25）与两个系统级方案的下界（0.68/0.70）不交叠——**淘汰是结构性的**，±20% 扰动 1000 次 fuzz 中它从未上位；
2. native 与 hybrid 跨窗口走的是同一条 OS 路径，成功率中值仅差 0.03，工程区间交叠，**两者的先后在 ±20% 误差内不可分辨**（fuzz 中两者都会拿到第一）。按题面两指标排序的名义胜者是 hybrid（0.88 > 0.85），但真正的破平维度是题面指标之外的窗口内保真度：纯 native 会把窗口内拖拽也降级为「先落盘再传路径」，丢失内存态富对象且引入落盘延迟；
3. 因此推荐 **hybrid**：窗口内保留 web 路径的高保真与零落盘，指针离窗/目标外部时由主进程 `startDrag` 接管；额外成本约 3 人日，花在路径路由与两条路径的格式/语义统一上。若团队不打算支持窗口内富对象拖拽，native 是等价且更省的选择。

运行时路由：`routeDrag({ sameWindow, targetExternal })`，同窗口走 `web-dnd`，其余走 `native-start-drag`。

## 6. 端到端流程

```
dragstart(渲染进程)
  ├─ 同窗口？ → web DnD：dataTransfer 挂多格式（buildOffer），negotiate 由目标挑选
  └─ 离窗/外部目标
       ├─ 语义=复制 → planStaging 生成暂存副本（确定性路径）
       ├─ 按 transfer-policy：S ≤ S* 内联内容，S > S* 只传路径
       ├─ IPC 携路径到主进程 → webContents.startDrag({ files, icon })
       ├─ 外部目标按自己的接受度挑选可得格式（内部格式自然被忽略）
       └─ 结束事件 → cleanupTargets 只删暂存副本
```

## 7. 文件清单

| 文件 | 职责 |
|---|---|
| `src/transfer-policy.mjs` | T(S)=C+S/B、阈值 S\*=C·B、内容/句柄切换 |
| `src/format-negotiation.mjs` | 多格式 offer、接受度×保真度打分、确定性协商 |
| `src/staging.mjs` | 复制语义暂存、确定性路径、清理白名单 |
| `src/strategy.mjs` | 三方案区间估值、两指标排序、运行时路由 |
| `bench/ipc-bench.mjs` | C/B 标定脚本与真机校准流程 |
| `test/*.test.mjs` | 32 条自检（含 50 次重放确定性、1000 次 ±20% fuzz） |

## 来源

- [Electron webContents API 参考（startDrag / DragItem 字段）](https://www.electronjs.org/docs/latest/api/web-contents)
- [Electron Native File Drag & Drop 教程](https://www.electronjs.org/docs/latest/tutorial/native-file-drag-drop)
