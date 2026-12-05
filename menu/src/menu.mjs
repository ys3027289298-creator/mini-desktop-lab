
// 菜单栏：结构构建、快捷键绑定、勾选状态、禁用项
export function buildMenu(spec, { platform = 'win32' } = {}) {
  return spec.map((item) => {
    if (item.type === 'separator') return { type: 'separator' };
    const out = { id: item.id, label: item.label };
    // mac 用 Cmd、其他用 Ctrl，标签显示要跟着变
    if (item.accel) out.accel = platform === 'darwin' ? item.accel.replace('Ctrl', 'Cmd') : item.accel;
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
