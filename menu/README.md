# menu

`node --test` 跑自检。

- 菜单结构、勾选/单选组、禁用、快捷键冲突：[src/menu.mjs](./src/menu.mjs)
- 右键菜单定位（坐标统一、边缘翻转、多屏比例、字体缩放叠加）：[src/context-menu.mjs](./src/context-menu.mjs)
  - `placeContextMenu()` 每次打开现算，返回物理位置、缩放后尺寸、翻转方向、剩余空间
  - `screenForWindow()` 按窗口中心所在屏取比例，中心在屏间空隙时退到光标所在屏
  - `totalScale()` = 界面缩放 × 字体缩放；尺寸与翻转判据都用这个乘积
  - 设计复盘与对照数据：[POSITIONING.md](./POSITIONING.md)
  - 对照脚本 `demo-positioning.mjs`（确定性输出，连跑两次逐字节相同）
  - 基线快照 `bench/positioning-baseline.json`
