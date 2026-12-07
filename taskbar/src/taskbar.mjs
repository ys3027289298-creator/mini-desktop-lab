
// 任务栏：图标合并、分组、缩略图、跳转列表
export function group(windows, keyOf) {
  const m = new Map();
  for (const w of windows) {
    const k = keyOf(w);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(w);
  }
  return [...m.entries()].map(([key, list]) => ({ key, count: list.length, windows: list }));
}

// 合并：同一应用的多窗口是否合并由设置决定，合并不影响真实窗口数
export function layout(groups, { combine = true } = {}) {
  return combine ? groups.map((g) => ({ ...g, display: 1 })) : groups.flatMap((g) => g.windows.map((w) => ({ window: w, display: 1 })));
}

// 缩略图：窗口最小化时也要有缩略图，缩略图的比例由窗口比例定出
export function thumb(win, box) {
  const scale = Math.min(box.width / win.width, box.height / win.height);
  return { width: Math.round(win.width * scale), height: Math.round(win.height * scale) };
}

// 跳转列表：最近打开的文件，数量由设置定出，太多会撑满菜单
export function jumpList(files, { max = 10 } = {}) {
  return files.slice(0, max);
}
