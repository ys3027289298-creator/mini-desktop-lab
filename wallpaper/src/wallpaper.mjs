
// 壁纸：填充模式、多屏、裁剪、切换
export function fit(image, screen, mode) {
  const rx = screen.width / image.width;
  const ry = screen.height / image.height;
  if (mode === "fill") { const s = Math.max(rx, ry); return { scale: s, crop: true }; }
  if (mode === "fit") { const s = Math.min(rx, ry); return { scale: s, crop: false }; }
  if (mode === "stretch") return { scale: null, stretch: true };
  return { scale: 1, tile: true };
}

// 多屏：每块屏可以有自己的壁纸，没配的用主的
export function perScreen(screens, config) {
  return screens.map((s) => ({ screen: s.id, image: config[s.id] ?? config.default ?? null }));
}

// 裁剪：填充模式下的偏移要能调，否则人脸可能被切掉
export function offset(image, screen, { x = 0.5, y = 0.5 } = {}) {
  const s = Math.max(screen.width / image.width, screen.height / image.height);
  const w = image.width * s, h = image.height * s;
  return { x: Math.round((w - screen.width) * x), y: Math.round((h - screen.height) * y) };
}

// 切换：切换壁纸要预加载，否则会先黑一下
export function prepare(next, current) {
  return { preload: next !== current, show: next };
}
