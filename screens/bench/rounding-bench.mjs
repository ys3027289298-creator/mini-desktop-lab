
// 基准：三种取整规则在同一批屏幕配置上的相邻错位像素。
// 运行：node screens/bench/rounding-bench.mjs
// 输出 JSON，便于写进设计文档；随机种子固定，两次运行结果相同。

import { layoutRow, compareRounding, seamCount } from '../src/screens.mjs';

const SCALES = [1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 3.0];

// 固定种子的线性同余，避免依赖 Math.random 的版本差异
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeLayout(rand, n) {
  return Array.from({ length: n }, () => {
    // 一半整数尺寸（常见控件），一半带小数（文字/图标按比例后的尺寸）
    return rand() < 0.5
      ? Math.round(8 + rand() * 232)
      : Math.round((10 + rand() * 190) * 8) / 8;
  });
}

const CASES = 2000;
const rand = lcg(0x5eed);
const stats = {
  floor: { max: 0, sum: 0, n: 0, seams: 0 },
  ceil: { max: 0, sum: 0, n: 0, seams: 0 },
  accum: { max: 0, sum: 0, n: 0, seams: 0 },
};
const ranks = { floor: 0, ceil: 0, accum: 0 };

for (let i = 0; i < CASES; i++) {
  const widths = makeLayout(rand, 3 + (i % 10));
  const scale = SCALES[i % SCALES.length];
  const order = compareRounding(widths, scale);
  ranks[order[0].mode]++;
  for (const mode of Object.keys(stats)) {
    const r = layoutRow(widths, scale, mode);
    const st = stats[mode];
    st.max = Math.max(st.max, r.maxDrift);
    st.sum += r.meanDrift;
    st.n++;
    st.seams += seamCount(widths, scale);
  }
}

const report = Object.fromEntries(
  Object.entries(stats).map(([mode, st]) => [mode, {
    maxAdjacentDriftPx: +st.max.toFixed(4),
    meanAdjacentDriftPx: +(st.sum / st.n).toFixed(4),
    meanSeams: +(st.seams / st.n).toFixed(2),
    winsAsBest: ranks[mode],
  }]),
);

console.log(JSON.stringify({ cases: CASES, scales: SCALES, report }, null, 2));
