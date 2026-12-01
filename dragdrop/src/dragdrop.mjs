
// 拖放：类型识别、路径规整、多文件、放置区判定
export function classify(paths) {
  const kinds = new Set();
  for (const p of paths ?? []) {
    const m = /\.([A-Za-z0-9]+)$/.exec(p);
    const ext = m ? m[1].toLowerCase() : '';
    if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) kinds.add('image');
    else if (['mp4', 'mov', 'mkv', 'webm'].includes(ext)) kinds.add('video');
    else if (['txt', 'md', 'json', 'csv'].includes(ext)) kinds.add('text');
    else kinds.add('other');
  }
  return [...kinds];
}

// 路径规整：统一分隔符、去掉 ./、拒绝 ..
export function normalizePath(p) {
  if (typeof p !== 'string' || !p) return null;
  if (p.includes('..')) return null;
  const s = p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
  return s.replace(/\/$/, '');
}

// 放置区命中：矩形包含点
export function hitZone(x, y, { x: zx, y: zy, w, h }) {
  if (!(w > 0) || !(h > 0)) return false;
  return x >= zx && x <= zx + w && y >= zy && y <= zy + h;
}

// 分批：一次拖太多要限制并发
export function batch(paths, size) {
  if (!Array.isArray(paths) || size <= 0) return [];
  const out = [];
  for (let i = 0; i < paths.length; i += size) out.push(paths.slice(i, i + size));
  return out;
}
