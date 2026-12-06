# mini-desktop-lab

桌面端方向的模块集合。`node --test` 跑全部自检。

## 启动配置治理（config/）

`config/` 是连错环境事故后的配置启动链修复：远端配置中心 → `appId+env` 隔离缓存 →
打包门禁校验过的兜底配置 → 环境无关安全默认值；全部失败即阻断启动并渲染带联系人的
错误页。另含版本协商、按版本分布保留九成覆盖、配置历史一键回滚。

- 设计与需求对照：[`config/README.md`](config/README.md)
- 单独跑配置自检：`node --test config/test/`
- 打包门禁：`node config/scripts/check-package-config.mjs --build-env production --config config/examples/baked.production.json`
