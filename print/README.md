# print

`node --test` 跑自检。

- 分页与缩放：[DESIGN.md](./DESIGN.md)
  - 每页容量：`pageCapacity()` = 每页行数 − 表头行数 − 页脚行数
  - 按高度分页：`planPages()` 先按内容宽度测量折行高度，再累计换页
  - 超宽处理：`planPrintWidth()` 先横向再缩放到下限（约 0.67），仍超宽用 `paginateColumns()` 分页打印列
  - `test/page-layout.test.mjs`：56 个场景用例（含原 12 个）
  - `bench/paging-bench.mjs`：500 份随机报表的固定种子基准，两次运行输出一致
