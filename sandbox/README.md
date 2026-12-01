# sandbox

进程沙箱：能力白名单、路径授权、参数校验、越权检测。

```bash
node --test                      # 全部模块自检（sandbox 含 33 个用例）
node bench/sandbox-security-bench.mjs 1500
# 复现软链/大小写/TOCTOU 三类绕过并对照 fd 方案 → artifacts/sandbox-security.json
```

## 路径授权的安全模型

`checkPath(cap, p, roots, options?)` 是加固后的路径检查，相对最初的字符串前缀实现修掉了三个绕过：

1. **软链逃逸**：比较前对目标和授权根都做 `fs.realpath`（`resolveRealPath`，目标尚不存在时
   解析最长存在祖先）。插件目录里 `link -> /etc` 时，词法路径虽在根前缀下，真实路径
   `/etc/passwd` 落在根外，返回 `{ ok:false, reason:'outside_root', realPath }`。
   注意 `path.normalize` 只折叠 `.`/`..`，不解析软链，不能替代 realpath。
2. **大小写语义**：默认 `caseSensitive:true`（Linux 卷语义）。目标是 Windows/macOS 或
   WSL DrvFs 等大小写不敏感卷时，创建策略传 `caseSensitive:false`（或 `caseInsensitive:true`），
   比较时两侧同折 `toLowerCase()`；也可用 `detectCaseSensitivity(dir)` 探测卷语义。
3. **TOCTOU**：`checkPath` 仍是「检查」，检查与打开之间的竞态窗口用户态压不到零。
   安全边界是原子的「解析 + 打开 + fd 身份复核」：

```js
import { createPolicy } from './src/sandbox.mjs';

const p = createPolicy({ allow: ['fs.read'], caseSensitive: false });
const r = p.openChecked('fs.read', '/plugin/Data/config.json', ['/plugin/Data'], 'r');
if (!r.ok) throw new Error(`拒绝访问: ${r.reason} (${r.realPath})`);
// r.fd 就是授权身份的内核句柄；后续全部操作基于 fd，不再传路径：
const buf = fs.readFileSync(r.fd);
fs.closeSync(r.fd);
```

- `openChecked(cap, path, roots, flags?, options?)`：`open` 后用 `/proc/self/fd/<fd>`
  取 fd 的内核真实路径并按根边界复核；失败自动关闭 fd。成功结果带 `fd / realPath / root / dev / ino`。
- `p.checkFd(fd, roots)`：对传递链路上已有的 fd 做身份复核。
- `p.readFile(cap, path, roots)` / `readFileChecked(...)`：打开→复核→`readFileSync(fd)`→关闭。
- `withCheckedFd(cap, path, roots, flags, (fd, info) => {...})`：推荐用法，回调内所有 IO 走 fd。
- 旧签名 `checkPath(cap, p, roots)` 与既有返回 reason（`denied/not_allowed/bad_path/outside_root`）
  保持兼容；显式 `..` 段仍在词法层直接判 `bad_path`。

## 路线决策：审核流程 vs fd 改造

`risk-decision.mjs` 把评审判据落成纯函数（无随机/时钟/顺序依赖，同一清单任意次评估结论一致）：

```
risk = P(插件审核漏过) × impact
risk > tolerance  → 'fd-file-descriptor'（必须做 fd 贯穿改造）
risk <= tolerance → 'audit-process'（可接受审核+流程路线，路径加固作为纵深）
```

- `decideRoute({ auditMissProbability, impact, tolerance })` / `mustUseFd(...)`
- `evaluateManifest(manifest, { tolerance })`：整套清单按最弱插件取最大风险，输出每插件裁决；
  插件顺序、对象键序打乱结果不变（有回归测试锁定）。
- `estimateAuditMissProbability(review)`：固定权重的审核控制清单 → 漏过概率估计（权重被测试锁定）。

## 参数校验

`checkArgs(spec, args)`：按 `{ 字段: 'string'|'number'|'boolean' }` 校验沙箱边界入参，
缺失字段不算错，类型不符在 `bad` 中列出字段名。
