
// 书签：层级、去重、排序、导入导出
export function add(tree, node, parentId = null) {
  const exists = (nodes) => {
    for (const n of nodes) {
      if (n.id === node.id) return true;
      if (n.children && exists(n.children)) return true;
    }
    return false;
  };
  if (exists(tree)) return { ok: false, reason: "exists" };
  if (parentId === null) return { ok: true, tree: [...tree, { ...node, children: node.children ?? [] }] };
  const walk = (nodes) => nodes.map((n) => {
    if (n.id === parentId) return { ...n, children: [...(n.children ?? []), { ...node, children: [] }] };
    return { ...n, children: n.children ? walk(n.children) : [] };
  });
  return { ok: true, tree: walk(tree) };
}

// 去重：同一个网址只保留一个，重复添加要提示而不是静默忽略
export function dedupeByUrl(tree) {
  const seen = new Set();
  const walk = (nodes) => nodes.filter((n) => {
    if (n.url) {
      if (seen.has(n.url)) return false;
      seen.add(n.url);
    }
    if (n.children) n = { ...n, children: walk(n.children) };
    return true;
  }).map((n) => n);
  return walk(tree);
}

// 排序：文件夹在前，同类按名称
export function sort(nodes) {
  return [...nodes].sort((a, b) => {
    const fa = a.url ? 1 : 0;
    const fb = b.url ? 1 : 0;
    if (fa !== fb) return fa - fb;
    return String(a.title).localeCompare(String(b.title));
  }).map((n) => (n.children ? { ...n, children: sort(n.children) } : n));
}

// 导出：转成扁平列表，路径用斜杠拼
export function flatten(tree, prefix = "") {
  const out = [];
  for (const n of tree) {
    const path = prefix ? prefix + "/" + n.title : n.title;
    if (n.url) out.push({ title: n.title, url: n.url, path });
    if (n.children) out.push(...flatten(n.children, path));
  }
  return out;
}
