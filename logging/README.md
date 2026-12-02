# logging

桌面端日志与诊断子系统：级别过滤、统一脱敏、用户数据目录落盘、按级别分层轮转、
崩溃现场短日志、一键导出诊断包（ZIP + 预算选档）、收集方式（主动导出/自动上传）
的 TTD 与隐私风险对照。

`node --test` 跑全部自检（本模块 88 例）；`node bench/logging-diagnostics-sim.mjs`
跑三结论校准与确定性仿真，证据写到仓库 `artifacts/logging-*.json`。

## 入口

```js
import { createDesktopLogger } from './src/logging.mjs';
import { exportDiagnosticPackage, createDiagnosticExportAction, diagnosticMenuDescriptor } from './src/diagnostics.mjs';

// 1) 日志器：自动解析 <userData>/logs（Win %APPDATA%、macOS Application Support、
//    Linux $XDG_DATA_HOME/~/.local/share），失败降级 temp 并在 location 里显式上报
const { logger, location } = createDesktopLogger({ appName: 'mini-desktop-lab' });
logger.info('started');
logger.warn('disk 92%');
logger.error('request failed', { password: 'x' }); // 落盘前统一脱敏
logger.crash('boom');                              // error + critical 短环 + crash-scene.log

// 2) 界面「导出诊断包…」按钮
const action = createDiagnosticExportAction({
  chooseSavePath: async () => '/path/to/diagnostic.zip', // 宿主注入 dialog.showSaveDialog
});
await action.run({ logDir: location.dir, config: loadConfig(), appVersion: '1.0.0' });
// 菜单项：diagnosticMenuDescriptor(action) → { label:'导出诊断包…', accelerator:'CmdOrCtrl+Shift+D', click }
```

## 文件

| 文件 | 职责 |
|---|---|
| `src/logging.mjs` | `createLogger`（旧 API 兼容）、统一脱敏关口、文件落点路由、`crash/status/close`、`createDesktopLogger`、`snapshot` |
| `src/redact.mjs` | 文本/键值/结构化配置脱敏；`redact`、`redactValue`、`redactConfig`、`isSensitiveKey` |
| `src/paths.mjs` | 三平台用户数据目录与日志目录策略、`resolveLogDir` 可写降级链、`looksLikeInstallDir` |
| `src/rotation.mjs` | 轮转常量与闭式 cap、`SizeRotatingWriter`（10MiB×5）、`CriticalTailWriter`（最近 500 条原子环）、级别路由、`writeSceneSnapshot`、受管文件盘点 |
| `src/zip.mjs` | 零依赖 ZIP writer/reader + CRC32（Node 18 可用） |
| `src/diagnostics.mjs` | 系统信息、预算式子与选档（full/essential/minimal）、`exportDiagnosticPackage`、尾部裁剪、UI 动作/菜单适配、附件上限预设 |
| `src/collection.mjs` | 主动导出 vs 自动上传的 TTD/隐私风险模型、加权排序 + 合规闸门、确定性 PRNG |
| `src/replay.mjs` | 固定脚本 `runLoggingReplay` / `replayTwice`（重放条数与内容哈希一致性） |
| `test/*.test.mjs` | 原始 13 例 + 脱敏/路径轮转/重放/诊断包/收集策略共 75 例 |

## 策略数值（三个结论）

- 位置：`<userData>/logs`（系统保证可写；不写安装目录；失败降级 + 显式错误）。
- 轮转保留：主日志 10 MiB × 5 = 50 MiB（全级别）；`errors.log` 5 MiB × 3 = 15 MiB（warn/error 长期）；
  `critical.log` 最近 500 条关键记录、不轮转（上界 2 MiB）；`crash-scene.log` 最近 200 条全级别。
- 诊断包：`B ≈ Σ日志 + 系统信息 + 配置 + 4KiB 容器开销 ≤ attachmentLimitBytes`
  （上界由工单附件限制决定，默认 25 MiB，预设 10/20/25）；超限逐级降档 + 尾部裁剪。
