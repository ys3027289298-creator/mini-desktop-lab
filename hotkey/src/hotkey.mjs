
// 全局快捷键：组合键匹配、冲突检测、用户改键、系统保留
export function parse(combo) {
  const parts = String(combo ?? "").toLowerCase().split("+").map((x) => x.trim()).filter(Boolean);
  const mods = new Set();
  let key = null;
  for (const p of parts) {
    if (["ctrl", "control"].includes(p)) mods.add("ctrl");
    else if (p === "shift") mods.add("shift");
    else if (["alt", "option"].includes(p)) mods.add("alt");
    else if (["cmd", "command", "meta", "super"].includes(p)) mods.add("meta");
    else key = p;
  }
  return { mods: [...mods].sort(), key };
}

// 匹配：修饰键必须完全一致，多按一个 shift 不该触发
export function matches(registered, pressed) {
  const a = parse(registered);
  const b = parse(pressed);
  if (a.key !== b.key) return false;
  return a.mods.length === b.mods.length && a.mods.every((m, i) => m === b.mods[i]);
}

// 冲突：同一条组合键被两个功能占用，必须先解决再注册
export function conflicts(registry, combo) {
  const target = parse(combo);
  const key = target.mods.join("+") + ":" + target.key;
  return registry.filter((r) => {
    const p = parse(r.combo);
    return p.mods.join("+") + ":" + p.key === key;
  });
}

// 系统保留：某些组合不能抢，抢了会顶掉系统的输入法切换等
export function reserved(combo, list) {
  const p = parse(combo);
  const key = p.mods.join("+") + ":" + p.key;
  return (list ?? []).some((r) => {
    const q = parse(r);
    return q.mods.join("+") + ":" + q.key === key;
  });
}
