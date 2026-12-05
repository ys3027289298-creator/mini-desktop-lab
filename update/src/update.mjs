
// 自动更新：版本比较、差分补丁、失败回滚、断点续传
export function canUpdate(current, latest, { allowPrerelease = false } = {}) {
  const p = /^(\d+)\.(\d+)\.(\d+)(?:-(\w+))?$/;
  const a = p.exec(current), b = p.exec(latest);
  if (!a || !b) return false;
  if (!allowPrerelease && b[4]) return false;
  for (let i = 1; i <= 3; i++) {
    const x = +a[i], y = +b[i];
    if (y > x) return true;
    if (y < x) return false;
  }
  return false;
}

// 差分补丁只对特定基础版本有效
export function pickPatch(current, patches) {
  return patches.find((p) => p.from === current) ?? null;
}

// 断点续传：已下载字节要校验连续性
export function nextChunk(downloaded, total, chunkSize) {
  if (downloaded < 0 || total < 0 || chunkSize <= 0) return null;
  if (downloaded >= total) return null;
  const end = Math.min(total, downloaded + chunkSize);
  return { from: downloaded, to: end };
}

// 更新失败要能回到上一个可用版本
export function createUpdateState() {
  let current = null;
  let previous = null;
  return {
    install(version) { previous = current; current = version; return current; },
    rollback() {
      if (!previous) return null;
      current = previous; previous = null;
      return current;
    },
    get current() { return current; },
    get previous() { return previous; },
  };
}
