
// 图片查看：缩放平移、边界、预加载、比例适配
export function fit(image, viewport, { mode = 'contain' } = {}) {
  const rx = viewport.width / image.width;
  const ry = viewport.height / image.height;
  const scale = mode === 'cover' ? Math.max(rx, ry) : Math.min(rx, ry);
  return { scale, width: image.width * scale, height: image.height * scale };
}

// 平移：缩放之后可平移的范围变大，但内容不能被拖出视口
export function pan(offset, content, viewport) {
  const maxX = Math.max(0, (content.width - viewport.width) / 2);
  const maxY = Math.max(0, (content.height - viewport.height) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, offset.x)),
    y: Math.max(-maxY, Math.min(maxY, offset.y)),
  };
}

// 预加载：只加载当前和左右各一张，全部加载会撑爆内存
export function preload(current, total, { radius = 1 } = {}) {
  const out = [];
  for (let d = -radius; d <= radius; d++) {
    const i = current + d;
    if (i >= 0 && i < total) out.push(i);
  }
  return out;
}

// 缩放档位：从适应窗口开始，最多放大到原图的一倍
export function zoomSteps(natural, fitted, { maxFactor = 2, steps = 5 } = {}) {
  const max = fitted * maxFactor;
  return Array.from({ length: steps }, (_, i) => fitted + (max - fitted) * (i / (steps - 1)));
}
