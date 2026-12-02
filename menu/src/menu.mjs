// 菜单栏：结构构建、快捷键显示、勾选状态、禁用项。
// 快捷键的解析与平台映射统一来自 shortcut 模块的「平台标准修饰键表」，
// 菜单只是快捷键表 + 单一状态源的派生视图，不再自己做字符串替换。
import { formatAccelerator } from '../../shortcut/src/shortcut.mjs';

export function buildMenu(spec, { platform = 'win32' } = {}) {
  return spec.map((item) => {
    if (item.type === 'separator') return { type: 'separator' };
    const out = { id: item.id, label: item.label };
    // 平台差异由标准修饰键表映射（darwin 主修饰显示 Cmd，其它显示 Ctrl），
    // 别名/大小写/组合顺序都由解析器归一，而不是 item.accel.replace('Ctrl','Cmd')。
    if (item.accel) {
      out.accel = formatAccelerator(item.accel, platform) ?? item.accel;
    }
    if (item.checked !== undefined) out.checked = !!item.checked;
    if (item.enabled === false) out.enabled = false;
    if (item.submenu) out.submenu = buildMenu(item.submenu, { platform });
    return out;
  });
}

// 勾选：单选组里点一个要把同组的其他取消
export function toggleChecked(menu, id, { group } = {}) {
  const walk = (items) => items.map((it) => {
    if (it.id === id) return { ...it, checked: !it.checked };
    if (group && it.group === group && it.checked) return { ...it, checked: false };
    if (it.submenu) return { ...it, submenu: walk(it.submenu) };
    return it;
  });
  return walk(menu);
}

// 禁用：没有打开的文档时，保存菜单要灰掉
export function applyEnabled(menu, canDo) {
  return menu.map((it) => {
    if (it.type === 'separator') return it;
    const out = { ...it, enabled: canDo(it.id) };
    if (it.submenu) out.submenu = applyEnabled(it.submenu, canDo);
    return out;
  });
}

// 快捷键冲突：同一组合注册两次会被系统忽略
export function findConflicts(menu) {
  const seen = new Map();
  const out = [];
  const walk = (items) => {
    for (const it of items) {
      if (it.accel) {
        if (seen.has(it.accel)) out.push({ accel: it.accel, ids: [seen.get(it.accel), it.id] });
        else seen.set(it.accel, it.id);
      }
      if (it.submenu) walk(it.submenu);
    }
  };
  walk(menu);
  return out;
}

// ── 解耦后的菜单视图：从权威快捷键表 + 单一动作状态源派生 ─────────────────────

// 由快捷键表（BindingTable 或规范化记录数组）直接构建菜单：
// 显示组合走平台映射表，enabled 走共享状态源 isEnabled ——
// 与快捷键分发调用的是同一个判定，不会出现“菜单灰着但快捷键能按”。
export function buildMenuFromBindings(bindings, state, { platform = 'win32' } = {}) {
  const records = Array.isArray(bindings) ? bindings : bindings?.list?.() ?? [];
  return records.map((b) => {
    if (!b || b.type === 'separator' || b.separator) return { type: 'separator' };
    const id = b.id;
    const item = { id, label: b.label ?? id };
    const accel = b.display ?? (b.accel ? formatAccelerator(b.accel, platform) : null);
    if (accel) item.accel = accel;
    if (state && typeof state.isEnabled === 'function' && state.has?.(id)) {
      item.enabled = !!state.isEnabled(id);
    } else {
      item.enabled = b.enabled !== false;
    }
    if (b.checked !== undefined) item.checked = !!b.checked;
    if (b.group !== undefined) item.group = b.group;
    return item;
  });
}

// 把一棵已存在的菜单树（含子菜单）的启用态同步到单一状态源；
// 状态源里没有的 id 保持原样，避免误伤纯展示项。
export function applyActionState(menu, state) {
  return menu.map((it) => {
    if (it.type === 'separator') return it;
    const out = { ...it };
    if (state && typeof state.isEnabled === 'function' && it.id && state.has?.(it.id)) {
      out.enabled = !!state.isEnabled(it.id);
    }
    if (it.submenu) out.submenu = applyActionState(it.submenu, state);
    return out;
  });
}

// 按 id 用权威表校正菜单上的显示组合（迁移期把旧内联 accel 收敛到表的平台映射）；
// 表里没有的条目保留原 accel。
export function syncMenuAccelerators(menu, tableOrRecords, { platform = 'win32' } = {}) {
  const records = Array.isArray(tableOrRecords) ? tableOrRecords : tableOrRecords?.list?.() ?? [];
  const byId = new Map();
  for (const r of records) if (r?.id) byId.set(r.id, r);
  const walk = (items) => items.map((it) => {
    if (it.type === 'separator') return it;
    const out = { ...it };
    const rec = byId.get(it.id);
    if (rec) out.accel = rec.display ?? formatAccelerator(rec.accel, platform);
    if (it.submenu) out.submenu = walk(it.submenu);
    return out;
  });
  return walk(menu);
}
