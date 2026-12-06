#!/usr/bin/env node
// 看板换显示器后的布局修复演示：相对存储 → 碰撞下推 → 行数预算 → 多屏面积选屏 → 重排触发。
// 运行：node grid/demo-layout.mjs
import {
  columns,
  toRelativeCard,
  projectCard,
  planDashboard,
  relayoutReason,
  screenByArea,
  dashboardSnapshot,
  replayDashboard,
} from './src/grid.mjs';

const line = (s) => console.log(s);

line('== 1. 旧的绝对坐标为什么会乱 ==');
// 同一张按一维槽位存储的卡：旧 3 列网格里在第二列（槽位 7 % 3 = 1），
// 窗口变宽到 5 列后同一槽位落到第三列（7 % 5 = 2）。
line(`槽位 7：3 列 -> col=${7 % 3}（第二列）；5 列 -> col=${7 % 5}（第三列）`);

line('\n== 2. 改成相对位置（rx = col / colsOld）==');
const saved = toRelativeCard({ id: 'old-card', col: 1, row: 0, span: 1 }, { fromCols: 3 });
line(`持久化记录：rx=${saved.rx.toFixed(4)}, rw=${saved.rw.toFixed(4)}（不再存 col/span）`);
for (const cols of [3, 5, 8]) {
  const p = projectCard(saved, cols);
  line(`  当前 ${cols} 列 -> col=${p.col}（左缘相对位置 ${(p.col / cols).toFixed(3)}，锚点不变）`);
}

line('\n== 3. 相对投影后重叠 -> 碰撞检测 + 后放项下推 ==');
const colliding = [
  { id: 'A', rx: 0, rw: 0.25, frequency: 10 },
  { id: 'B', rx: 0, rw: 0.25, frequency: 20 },
  { id: 'C', rx: 0, rw: 0.25, frequency: 30 },
];
const r3 = planDashboard(colliding, { cols: 4 });
line(`4 列下三张同锚点卡最终行号：${r3.cards.map((c) => `${c.id}@row${c.row}`).join(', ')}`);

line('\n== 4. 下推后超一屏 -> 限制行数，按频率保留 / 压缩可缩放卡片 ==');
const board = [
  { id: '图表-流量', rx: 0, rw: 0.5, kind: 'chart', frequency: 100 },
  { id: '列表-工单', rx: 0.5, rw: 0.5, kind: 'list', frequency: 80 },
  { id: '图表-趋势', rx: 0, rw: 0.5, kind: 'chart', frequency: 10, rowSpan: 2 },
  { id: '列表-消息', rx: 0.5, rw: 0.5, kind: 'list', frequency: 5 },
  { id: '卡片-日活', rx: 0, rw: 0.25, frequency: 40 },
  { id: '卡片-收入', rx: 0.25, rw: 0.25, frequency: 30 },
  { id: '卡片-留存', rx: 0.5, rw: 0.25, frequency: 20 },
  { id: '卡片-设置', rx: 0.75, rw: 0.25, frequency: 15 },
];
const r4 = planDashboard(board, { width: 1200, height: 900 });
line(`列数=${r4.cols}，行数上限=${r4.maxRows}，实际行数=${r4.rowsUsed}，fits=${r4.fits}，策略=${r4.strategy}`);
line(`保留：${r4.keptIds.join(', ')}`);
line(`隐藏（低频，存储中保留不删除）：${r4.hiddenIds.join(', ') || '无'}`);
line(`压缩（图表可缩放）：${r4.shrunk.map((e) => `${e.id} ${e.rowSpanFrom}->${e.rowSpanTo} 行`).join('；') || '无'}`);

line('\n== 5. 多屏：按窗口所占面积最大的那块屏算列数 ==');
const screens = [
  { id: '左屏-1200', x: 0, y: 0, w: 1200, h: 1080 },
  { id: '右屏-1920', x: 1200, y: 0, w: 1920, h: 1080 },
];
const windowOnRight = { x: 1000, y: 0, w: 800, h: 1080 };
const screen = screenByArea(windowOnRight, screens);
line(`窗口 ${JSON.stringify(windowOnRight)} 跨两屏，面积主导屏=${screen.id}，按其宽度算列数=${columns(screen.w)}`);

line('\n== 6. 重排触发：只监听尺寸会漏掉跨屏拖动 ==');
const before = { window: { x: 200, y: 0, w: 800, h: 600 }, screens };
const after = { window: { x: 1500, y: 0, w: 800, h: 600 }, screens };
line(`窗口宽高不变、从左屏拖到右屏：relayoutReason=${JSON.stringify(relayoutReason(before, after))}`);
line('  -> 旧逻辑只在 window 尺寸变化时重排，此场景不会触发；新逻辑比较主导屏与列数。');

line('\n== 7. 同一串缩放/拖拽重放两次，布局逐字段相同 ==');
const seq = [
  { width: 1200, height: 900 },
  { window: before.window, screens },
  { window: after.window, screens },
  { width: 2560, height: 1440 },
];
const s1 = replayDashboard(board, seq).map(dashboardSnapshot);
const s2 = replayDashboard(board, seq).map(dashboardSnapshot);
line(`两次重放快照一致：${JSON.stringify(s1) === JSON.stringify(s2)}；各帧列数=${s1.map((s) => s.cols).join(',')}`);
