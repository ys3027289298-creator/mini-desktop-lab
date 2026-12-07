
// 右键菜单：位置、边界、项状态、键盘
export function place(x, y, size, view) {
  const left = Math.min(x, Math.max(0, view.width - size.width));
  const top = Math.min(y, Math.max(0, view.height - size.height));
  return { left, top, flippedX: left < x, flippedY: top < y };
}

// 项状态：禁用项不响应，但位置要保留，否则菜单会跳动
export function items(list) {
  return list.map((i) => ({ ...i, clickable: i.disabled !== true && i.hidden !== true }));
}

// 键盘：上下移动跳过禁用项，循环到底回到头
export function move(list, index, dir) {
  const ok = list.map((i, k) => (i.clickable === false ? -1 : k)).filter((k) => k >= 0);
  if (!ok.length) return { index: -1 };
  const at = ok.indexOf(index);
  const next = at < 0 ? ok[0] : ok[(at + dir + ok.length) % ok.length];
  return { index: next };
}

// 关闭：点击外部要关，Esc 要关，滚动也要关
export function close(reason) {
  return { closed: ["outside", "esc", "scroll", "blur"].includes(reason) };
}
