# hotkey

`node --test` 跑自检。

最小匹配原语：解析、精确匹配、冲突/保留查询。完整注册策略（唯一性前置检查、
系统保留清单、改键实时校验、误触防护）在 `../shortcut/src/shortcut.mjs`
（见 `shortcut/README.md`）。

- `parse`：组合键 → `{ mods, key }`，别名归一、顺序无关。
- `matches`：修饰键集合必须完全一致（多按一个 Shift 不触发）。
- `conflicts`：在某个注册表里查同组合的占用者。
- `reserved`：对照系统保留清单查组合。
