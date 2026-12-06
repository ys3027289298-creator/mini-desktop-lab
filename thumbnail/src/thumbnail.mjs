
// 缩略图：尺寸计算、失败回退、批量去重、缓存键
export function fit(width, height, box) {
  const scale = Math.min(box / width, box / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

// 缓存键：同一文件不同版本要区分，否则改了文件还显示旧缩略图
export function cacheKey(path, mtime, size) {
  return `${path}|${mtime}|${size}`;
}

// 批量：同一路径在队列里只排一次，滚动列表会反复请求同一张
export function dedupe(requests) {
  const seen = new Set();
  const out = [];
  for (const r of requests) {
    const k = cacheKey(r.path, r.mtime, r.size);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

// 失败：生成失败要记下来，不能无限重试拖慢列表
export function retryPolicy(attempt, { max = 2 } = {}) {
  if (attempt >= max) return { retry: false, reason: "give_up" };
  return { retry: true, delayMs: Math.min(5000, 300 * Math.pow(2, attempt)) };
}
