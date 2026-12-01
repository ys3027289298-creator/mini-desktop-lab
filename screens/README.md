# screens

`node --test` 跑自检。

- 坐标换算与跨屏归属：`src/screens.mjs`（`toDIP` / `toPhysical` / `screenOf` / `transferScale`）
- 多屏 DPI 缩放：[DESIGN.md](./DESIGN.md)
  - 缩放监听：`watchScale()` 订阅显示配置事件，500 ms 合并重排
  - 跨屏策略：`crossScreenPolicy()` / `scaleForWindow()`，差 < 一档按主屏，≥ 一档按窗口中心屏
  - 尺寸取整：`layoutRow()` 累计误差补偿，相邻最大错位 0.5 物理像素
  - 拔屏回迁：`rehomeWindows()` 先切目标比例再挪位置
  - `test/dpi-scale.test.mjs`：36 个场景用例
  - `bench/rounding-bench.mjs` / `bench/scale-sim.mjs`：固定种子基准，两次运行输出一致
