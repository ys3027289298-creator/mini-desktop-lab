// 灰度发布：排序改动跟着版本走，灰度期间新旧两套并存，按用户稳定分流，出错能回退

// 稳定哈希：同一个用户每次请求落同一个桶，不能让用户在新旧排序之间来回跳
function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// 分流：百分比决定新排序的桶宽，0 全旧、100 全新
export function assign(user, percent) {
  const bucket = hash32(String(user)) % 100;
  return { bucket, variant: bucket < percent ? 'new' : 'old' };
}

// 灰度推进：只扩不缩，回退直接归零，防止比例配置被误改得来回震荡
export function nextPercent(current, target) {
  if (target === 0) return 0;
  if (target <= current) return current;
  return target;
}

// 新旧两套的排序差异：灰度期要持续盯着，新排序在文本框里应与旧排序完全一致
export function rankDiff(legacy, typed) {
  const moved = [];
  const limit = Math.max(legacy.length, typed.length);
  for (let i = 0; i < limit; i++) {
    if (legacy[i]?.text !== typed[i]?.text) {
      moved.push({ text: typed[i]?.text ?? legacy[i].text, at: i });
    }
  }
  return { changed: moved.length > 0, moved };
}

// 熔断：核心指标劣化超过阈值就回退，回退后所有用户回到旧排序
export function shouldRollback(metrics, { maxRegression = 0 } = {}) {
  const delta = metrics.after - metrics.before;
  if (delta > maxRegression) {
    return { rollback: true, percent: 0, reason: `metric +${delta} over threshold ${maxRegression}` };
  }
  return { rollback: false, percent: metrics.percent };
}
