
// 拖放区：命中判定、类型、多文件、进度
export function hit(point, zone) {
  return {
    inside: point.x >= zone.x && point.x <= zone.x + zone.width
      && point.y >= zone.y && point.y <= zone.y + zone.height,
  };
}

// 类型：按扩展名判，白名单外的拒绝并给出原因
export function accept(name, allowed) {
  const ext = String(name).toLowerCase().split(".").pop();
  return { ok: allowed.includes(ext), ext };
}

// 多文件：总大小超限要整体拒绝，不是逐个拒绝
export function total(files) {
  const bytes = files.reduce((a, f) => a + f.size, 0);
  return { bytes, mb: Math.round(bytes / 1048576 * 100) / 100 };
}

// 进度：百分比按字节算，不按文件个数算
export function progress(done, size) {
  if (!size) return { percent: 0 };
  return { percent: Math.min(100, Math.round((done / size) * 100)) };
}
