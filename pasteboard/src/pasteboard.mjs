
// 粘贴板：多类型、序列化、序列号、敏感
export function serialize(entries) {
  return entries.map((e) => `${e.type}:${e.data.length}`).join("|");
}

// 序列号：每次写入递增，粘贴方用它判断内容有没有变
export function next(changeCount) {
  return changeCount + 1;
}

// 敏感：标记为敏感的条目只在本地可用，不能同步
export function syncable(entry, { allowSync = true } = {}) {
  if (entry.sensitive) return { sync: false, reason: "sensitive" };
  if (!allowSync) return { sync: false, reason: "sync_disabled" };
  return { sync: true };
}

// 读取：优先给最富的类型，降级顺序由调用方给
export function pick(entry, order) {
  for (const t of order ?? []) if (entry.types?.[t]) return { type: t, data: entry.types[t] };
  return { type: null };
}
