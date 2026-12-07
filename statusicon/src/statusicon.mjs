
// 托盘图标：状态优先级、角标、菜单、刷新
export function state(list) {
  const rank = { error: 0, warn: 1, busy: 2, idle: 3 };
  return list.slice().sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9))[0] ?? "idle";
}

// 角标：未读数超上限就显示加号，上限由图标尺寸定出
export function badge(count, max = 99) {
  if (count <= 0) return null;
  return count > max ? `${max}+` : String(count);
}

// 菜单：菜单项要跟着状态变，错误态才显示重试
export function menu(current) {
  const base = [{ id: "open", label: "打开" }, { id: "quit", label: "退出" }];
  if (current === "error") base.unshift({ id: "retry", label: "重试" });
  return base;
}

// 刷新：图标刷新有节流，节流窗口由渲染开销定出
export function throttle(at, lastAt, windowMs = 200) {
  return { update: at - lastAt >= windowMs, wait: Math.max(0, windowMs - (at - lastAt)) };
}
