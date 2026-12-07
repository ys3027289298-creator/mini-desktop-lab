
// 快捷键：解析、冲突、平台差异、作用域
export function parse(accel) {
  const parts = String(accel).split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop();
  return { key, mods: parts.sort(), text: [...parts.sort(), key].join("+") };
}

// 冲突：同一组修饰键加同一个键就是冲突，作用域不同不算
export function conflict(list) {
  const map = new Map();
  const out = [];
  for (const s of list) {
    const k = `${(s.scope ?? "global")}|${parse(s.accel).text}`;
    if (map.has(k)) out.push([map.get(k), s.id]);
    else map.set(k, s.id);
  }
  return out;
}

// 平台：苹果用 meta，其他用 ctrl，同一个动作要写两份
export function platform(accel, mac) {
  const p = parse(accel);
  const mods = p.mods.map((m) => (m === "mod" ? (mac ? "meta" : "ctrl") : m));
  return { key: p.key, mods };
}

// 作用域：只在当前激活的作用域里匹配，由栈顶定出
export function resolve(stack, accel) {
  const top = stack[stack.length - 1] ?? "global";
  return { scope: top, text: parse(accel).text };
}
