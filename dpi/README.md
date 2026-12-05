# dpi

`node --test` 跑自检。

- 基础换算与尺寸校验：`src/dpi.mjs`（`toPhysical` / `toLogical` / `alignLine` / `pickScale` / `safeSize`）
- 多屏 DPI 三件套：[DESIGN.md](./DESIGN.md)
  - 比例取值时机：`src/scale-policy.mjs` — `scaleForWindow()` 每帧按窗口中心点所在屏现算，中心在空隙时取重叠面积最大屏
  - 线宽对齐规则：`src/line-align.mjs` — `alignLineWidth()` 把线宽对齐到整数物理像素再换回逻辑像素
  - 资源准备方式：`src/asset-plan.mjs` — `buildAssetPlan()` 1x/2x 两套位图 + 按复杂度混用矢量
  - `test/scale-policy.test.mjs`、`test/line-align.test.mjs`、`test/asset-plan.test.mjs`
  - `bench/scale-timing-bench.mjs` / `bench/asset-bench.mjs`：纯计算基准，两次运行输出一致
