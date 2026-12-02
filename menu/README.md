# menu

菜单栏模块：结构构建、勾选/单选组、按条件禁用、快捷键冲突检测，以及
解耦改造后的**派生视图**能力。

```bash
npm test                       # 仓库全部自检（330 例）
node --test menu/test/         # 本模块基线 11 例 + 解耦集成 7 例
```

## 与 shortcut 模块的分工

快捷键的权威数据在 `shortcut` 模块的独立快捷键表（`createBindingTable` /
`createShortcutSystem`）与单一动作状态源（`createActionState`）里；
menu 不再自己持有快捷键注册/分发逻辑：

- `buildMenu(spec, { platform })`：构建菜单结构。`accel` 的平台映射已改为
  调用 `shortcut` 的 `formatAccelerator`——规则来自
  `PLATFORM_STANDARD_MODIFIER` 标准修饰键表（darwin→`Cmd`/`meta`，
  win32/linux→`Ctrl`/`ctrl`），不再用 `accel.replace('Ctrl', 'Cmd')`
  这类字符串替换（后者认不出 `Control` 等别名）。
- `buildMenuFromBindings(bindings, state, { platform })`：从权威快捷键表
  直接派生菜单，显示组合走平台表、`enabled` 走 `state.isEnabled(id)`。
- `applyActionState(menu, state)`：把已有菜单树（含子菜单）的启用态同步到
  单一状态源；状态源里没有的 id 保持原样。
- `syncMenuAccelerators(menu, table, { platform })`：按 id 用权威表校正旧
  内联菜单上的显示组合，用于迁移期收敛。
- `toggleChecked` / `applyEnabled` / `findConflicts`：基线能力保持不变。

关键不变量：菜单 `enabled` 与快捷键分发判定来自同一个状态源，因此不会出现
「菜单灰着但快捷键能按」的矛盾。跨来源（菜单 accel 与独立表）的重复组合由
`shortcut.findRegistrationConflicts` / `unifyBindings` 检测并收敛为每键一次
注册。设计对照与数值见 `../shortcut/README.md` 与
`../artifacts/shortcut-decouple-report.json`（由 `../shortcut/demo.mjs` 生成）。
