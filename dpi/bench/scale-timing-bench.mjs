// 基准：三种比例取值时机（按窗口中心 / 启动快照 / 防抖）在同一条跨屏拖动轨迹上的表现。
// 运行：node dpi/bench/scale-timing-bench.mjs
// 输出 JSON；轨迹由固定数据生成，两次运行逐字相同。

import { makeDragTrace, replayDrag } from '../src/scale-policy.mjs';

export const SCREENS = {
  // 笔记本 100% + 外接 200%，界面以外接屏为准
  office: [
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true, id: 'laptop' },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 2, id: 'monitor' },
  ],
  // 笔记本 125% + 投影 100%
  projector: [
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1.25, primary: true, id: 'laptop' },
    { x: 1920, y: 0, w: 1280, h: 720, scale: 1, id: 'projector' },
  ],
  // 两屏缩放差半档（1x vs 1.5x）
  half: [
    { x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true, id: 'laptop' },
    { x: 1920, y: 0, w: 2560, h: 1440, scale: 1.5, id: 'monitor' },
  ],
};

const FRAMES = 120;
const MODES = ['center', 'startup', 'debounce'];

export function run(screens, { frames = FRAMES, debounceMs = 500 } = {}) {
  const trace = makeDragTrace({ fromX: 500, toX: 2700, y: 100, w: 800, h: 500, frames });
  const out = {};
  for (const mode of MODES) {
    const r = replayDrag(trace, screens, { mode, debounceMs });
    out[mode] = {
      staleFrames: r.staleFrames,
      staleRate: +(r.staleFrames / r.frames.length).toFixed(4),
      reflows: r.reflows,
      finalPhysicalWidth: r.sizes[r.sizes.length - 1],
    };
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('scale-timing-bench.mjs')) {
  const report = Object.fromEntries(
    Object.entries(SCREENS).map(([name, screens]) => [name, run(screens)]),
  );
  console.log(JSON.stringify({ frames: FRAMES, debounceMs: 500, report }, null, 2));
}
