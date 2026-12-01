
// 基准：窗口跨屏拖动时重排次数、比例错的帧比例、两种跨屏策略的偏差。
// 运行：node screens/bench/scale-sim.mjs
// 固定种子 + 固定采样节奏，两次运行输出逐字相同。

import { crossScreenPolicy, scaleForWindow, SCALE_DEBOUNCE_MS } from '../src/screens.mjs';

// 60 Hz 采样，模拟 1 秒在两屏交界处拖动；窗口中心在边界两侧 ±jitter 像素内抖动。
// 返回窗口中心相对屏幕并集左边的物理坐标。
function trace(seed, screens, { frames = 60, jitterPx = 1 } = {}) {
  let s = seed >>> 0;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const boundary = screens[0].x + screens[0].w;
  const left = Math.min(...screens.map((sc) => sc.x));
  const right = Math.max(...screens.map((sc) => sc.x + sc.w));
  const out = [];
  let center = boundary;
  for (let f = 0; f < frames; f++) {
    center += (rand() - 0.5) * 2 * jitterPx;
    center = Math.min(boundary + 2, Math.max(boundary - 2, center));
    out.push(center - left);
    void right;
  }
  return out;
}

const SCREENS = {
  // 笔记本 125%，投影 100%：典型「界面按笔记本比例渲染再被系统缩小」
  projector: [
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1.25, primary: true, id: 'laptop' },
    { x: 1920, y: 0, w: 1280, h: 720, scale: 1, id: 'projector' },
  ],
  // 双屏办公：主屏 100%，副屏 125%（差一档，按窗口中心）
  office: [
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true, id: 'laptop' },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.25, id: 'monitor' },
  ],
  // 副屏 150%（差两档）
  hiDpi: [
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true, id: 'laptop' },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.5, id: 'monitor' },
  ],
};

function winAt(centerX, screens) {
  const left = Math.min(...screens.map((s) => s.x));
  const w = 800;
  return { x: Math.round(left + centerX - w / 2), y: 100, w, h: 500 };
}

// 策略：'follow-center'（按窗口中心，带防抖）| 'follow-center-nodedupe' | 'primary'
function relayouts(tracePoints, screens, strategy) {
  let applied = 0;
  let lastApplied = null;
  let pendingSince = -1;
  let candidate = null;
  for (let f = 0; f < tracePoints.length; f++) {
    const t = f * (1000 / 60);
    const w = winAt(tracePoints[f], screens);
    const scale = strategy === 'primary'
      ? screens[0].scale
      : scaleForWindow(w, screens);
    if (strategy === 'follow-center-nodedupe') {
      if (scale !== lastApplied) { applied++; lastApplied = scale; }
      continue;
    }
    if (pendingSince < 0) { pendingSince = t; candidate = scale; }
    // 500ms 窗口内只保留最后一次
    if (t - pendingSince >= SCALE_DEBOUNCE_MS) {
      if (candidate !== lastApplied) { applied++; lastApplied = candidate; }
      pendingSince = t;
      candidate = scale;
    } else {
      candidate = scale;
    }
  }
  if (candidate !== null && candidate !== lastApplied) applied++;
  return applied;
}

// 陈旧比例的帧：渲染比例停在启动时的值，与当前窗口实际所在屏的比例不符，
// 系统只能整窗拉伸，文字发虚。used 返回「启动快照」冻结的渲染比例。
function staleScaleFrames(tracePoints, screens, used) {
  let bad = 0;
  let worst = 0;
  for (const c of tracePoints) {
    const w = winAt(c, screens);
    const target = scaleForWindow(w, screens);
    const d = Math.abs(used - target) / target;
    if (d > 1e-9) bad++;
    worst = Math.max(worst, d);
  }
  return { ratio: bad / tracePoints.length, worst: +worst.toFixed(4) };
}

// 跨屏策略对比：窗口完全落在副屏上时，按主屏渲染/按中心屏渲染的位图拉伸倍数。
// 位图拉伸倍数 = 目标屏比例 / 实际渲染比例；1 表示像素一比一，没有二次缩放。
function policyStretch(screens) {
  const w = winAt(screens[0].w + Math.round(screens[1].w / 2) - 400, screens); // 完全在副屏
  const target = screens[1].scale;
  const primaryRender = screens[0].scale;
  const centerRender = screens[1].scale;
  return {
    policy: crossScreenPolicy(screens, w),
    primaryStretch: +(target / primaryRender).toFixed(4),
    centerStretch: +(target / centerRender).toFixed(4),
  };
}

const points = {};
for (const [name, screens] of Object.entries(SCREENS)) points[name] = trace(0x1234, screens);
const rows = [];
for (const [name, screens] of Object.entries(SCREENS)) {
  const policy = crossScreenPolicy(screens);
  const pts = points[name];
  rows.push({
    config: name,
    policy,
    relayoutsNoDedupe: relayouts(pts, screens, 'follow-center-nodedupe'),
    relayoutsWithDedupe: relayouts(pts, screens, 'follow-center'),
    relayoutsPrimary: relayouts(pts, screens, 'primary'),
    staleScaleFrames: name === 'projector'
      ? {
          frozenAtStartup: staleScaleFrames(pts, screens, 1.25),

        }
      : null,
  });
}

const projectPolicy = {
  belowOneStep: policyStretch([
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.2 },
  ]),
  oneStep: policyStretch([
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.25 },
  ]),
  twoSteps: policyStretch([
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.5 },
  ]),
};

console.log(JSON.stringify({ framesPerConfig: 60, rows, projectPolicy }, null, 2));
