
// 电源管理：休眠阻止、唤醒恢复、电池策略、防抖
export function shouldBlockSleep(reason) {
  const blocking = ['download', 'sync', 'presentation', 'upload'];
  return blocking.includes(reason);
}

// 唤醒：定时任务在休眠期间没跑，醒来要判断是否补偿
export function catchUpAfterWake({ lastRunAt, intervalMs, now, maxMissed = 1 }) {
  if (!(intervalMs > 0) || now <= lastRunAt) return { runs: 0 };
  const missed = Math.floor((now - lastRunAt) / intervalMs);
  return { runs: Math.min(missed, maxMissed), missed, capped: missed > maxMissed };
}

// 电池策略：低电量时降低刷新频率，但降到 0 会让界面僵死
export function refreshPolicy({ onBattery, percent }, { minHz = 1 } = {}) {
  if (!onBattery) return { hz: 60 };
  if (percent <= 20) return { hz: Math.max(minHz, 15), saver: true };
  return { hz: 30, saver: false };
}

// 防抖：系统会连续发多次电源事件，重复处理会闪屏
export function debounceEvents(events, { windowMs = 500 } = {}) {
  const out = [];
  let last = null;
  for (const e of events) {
    if (last !== null && e.at - last < windowMs && out.length && out[out.length - 1].type === e.type) continue;
    out.push(e);
    last = e.at;
  }
  return out;
}
