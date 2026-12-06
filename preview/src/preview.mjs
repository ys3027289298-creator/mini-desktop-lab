
// 文件预览：类型识别、可预览判定、降级、大小限制
export function kind(name) {
  const ext = String(name ?? "").toLowerCase().split(".").pop();
  const map = {
    png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
    pdf: "pdf", txt: "text", md: "text", json: "text", csv: "text",
    mp4: "video", mov: "video",
  };
  return map[ext] ?? "unknown";
}

// 可预览：类型支持且体积在阈值内，超出要用户确认
export function canPreview(name, size, { maxBytes = 20 * 1024 * 1024 } = {}) {
  const k = kind(name);
  if (k === "unknown") return { ok: false, reason: "unsupported" };
  if (size > maxBytes) return { ok: false, reason: "too_large", size, maxBytes };
  return { ok: true, kind: k };
}

// 降级：不能预览时给什么，文本给前若干字节，其他给图标
export function fallback(k, size) {
  if (k === "text" && size < 1024 * 1024) return { mode: "firstBytes", bytes: 4096 };
  return { mode: "icon" };
}

// 标题：预览窗口的标题要用文件名，不能显示完整路径
export function title(path) {
  return String(path ?? "").split(/[\\/]/).pop() || "";
}
