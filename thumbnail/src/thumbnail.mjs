
// 缩略图：尺寸计算、失败回退、批量去重、缓存键
export function fit(width, height, box) {
  const scale = Math.min(box / width, box / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

// 缓存键：同一文件不同版本要区分，否则改了文件还显示旧缩略图
export function cacheKey(path, mtime, size) {
  return `${path}|${mtime}|${size}`;
}

// 窗口缓存键：缩略图抓在窗口第一次显示时会留下空白画面，
// 键里要带上内容版本，内容变了就必须重新生成，而不是命中旧图
export function windowCacheKey(windowId, contentRevision) {
  return `win:${windowId}|${contentRevision}`;
}

// 受限缓存：放在缓存目录里，满了按最近最少使用淘汰。
// 读取也算使用，否则常用的图会被更早淘汰；已存在再写不重复计数。
export function createThumbCache({ maxEntries = 100 } = {}) {
  const entries = new Map();
  const touch = (k, v) => {
    entries.delete(k);
    entries.set(k, v);
  };
  return {
    get(key) {
      if (!entries.has(key)) return null;
      const v = entries.get(key);
      touch(key, v);
      return v;
    },
    set(key, value) {
      if (entries.has(key)) touch(key, value);
      else entries.set(key, value);
      // 插入后超上限，从最旧的开始淘汰
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        entries.delete(oldest);
      }
      return { size: entries.size };
    },
    peek(key) { return entries.get(key) ?? null; },
    delete(key) { return entries.delete(key); },
    get size() { return entries.size; },
    keys() { return [...entries.keys()]; },
  };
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
