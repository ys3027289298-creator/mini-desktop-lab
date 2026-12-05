
// 托盘菜单：勾选状态、分组、禁用项、点击派发
export function createMenu(items) {
  const state = new Map();
  for (const it of items) {
    if (it.type === 'checkbox') state.set(it.id, !!it.checked);
  }
  return {
    items,
    toggle(id) {
      if (!state.has(id)) return null;
      state.set(id, !state.get(id));
      return state.get(id);
    },
    isChecked(id) { return state.get(id) ?? null; },
    // 菜单项可见性：按条件过滤，分隔符在首尾要丢掉
    visible() {
      const out = items.filter((it) => it.type !== 'separator' && (it.visible === undefined || it.visible));
      while (out.length && out[0].type === 'separator') out.shift();
      while (out.length && out[out.length - 1].type === 'separator') out.pop();
      return out;
    },
    dispatch(id) {
      const it = items.find((x) => x.id === id);
      if (!it) return { ok: false, reason: 'not_found' };
      if (it.enabled === false) return { ok: false, reason: 'disabled' };
      if (it.type === 'checkbox') return { ok: true, checked: this.toggle(id) };
      return { ok: true };
    },
  };
}
