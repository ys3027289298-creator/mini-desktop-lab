
// 原生系统 API：通知去重、剪贴板格式、电源状态、节流
export function createNotifier({ minIntervalMs = 1000, now = () => Date.now() } = {}) {
  const last = new Map();
  return {
    // 同一 key 在间隔内只弹一次，避免刷屏
    notify(key, title) {
      const t = now();
      if (last.has(key) && t - last.get(key) < minIntervalMs) {
        return { shown: false, reason: 'throttled' };
      }
      last.set(key, t);
      return { shown: true, title };
    },
    reset(key) { last.delete(key); },
  };
}

// 剪贴板：优先给应用能识别的格式
export function pickFormat(available, preferred) {
  for (const p of preferred) if (available.includes(p)) return p;
  return null;
}

// 电源：电池低电量时降频，接电源恢复
export function powerPolicy({ onBattery, level }, { lowAt = 0.2, criticalAt = 0.05 } = {}) {
  if (!onBattery) return { mode: 'full', fps: 60, sync: 'always' };
  if (level <= criticalAt) return { mode: 'critical', fps: 15, sync: 'manual' };
  if (level <= lowAt) return { mode: 'saver', fps: 30, sync: 'auto' };
  return { mode: 'full', fps: 60, sync: 'always' };
}
