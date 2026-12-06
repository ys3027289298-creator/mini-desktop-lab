// 看板布局编排入口：完整管线的对外门面。
// 实现都在 ./grid.mjs（相对坐标、碰撞、行数预算、多屏选屏、触发判定），
// 这里原样转出，方便调用方按「看板布局」语义引入：
//   import { planDashboard } from '../src/dashboard.mjs';
export * from './grid.mjs';
