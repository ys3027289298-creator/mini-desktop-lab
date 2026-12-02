# signature

更新包签名、证书准入、可信时间戳与多平台签名/公证流程。`node --test` 跑自检，
`npm run bench:signature` 跑三个结论的闭式公式 vs 实测校准（全部 ±20% 内）。

事故起点：Windows 新装报「发布者未知」并直接拦截 —— 签名证书过期，而流水线从不校验有效期，
过期后照签。本模块把题目里的三个问题逐个落成**可执行规则 + 可测实现 + 校准基准**，
并保证同一个包（含重签两次）得到同一个校验结论。

```bash
npm test                      # 全仓 342 个自检（signature 模块 63 个）
npm run test:signature        # 只跑 signature/
npm run bench:signature      # 三个基准，输出 JSON，校准超 ±20% 会以退出码 1 失败
node signature/src/admission-cli.mjs --chain cert-chain.pem --threshold-days 30
```

---

## 三个结论（先给答案）

### 结论 1：证书准入阈值 = 30 天；校验位置选「独立准入检查」（方案 B）

**规则**：构建前解析签名证书链（Node 内置 `X509Certificate`，真实 X.509，无外部依赖），
取每张证书 `notAfter` 与当前时间的差值；任一证书满足 `剩余天数 < 30`（或已过期/未生效/链断裂）
即 `abort`，准入 CLI 退出码 `2`，流水线必须中止并告警；退出码 `0` 才允许开始构建/签名。
边界口径：**恰好 30 天放行，差 1ms 中止**（阈值本身已含缓冲，30 天正好覆盖整条换证流程）。

阈值是流程耗时的闭式和，不是拍的安全系数：

```
thresholdDays = 采购天数 + 验证天数 + 改流水线天数 + 缓冲
             = 10        + 7         + 5             + 8      = 30 天
```

四段默认值在 `src/cert-policy.mjs` 的 `CERT_LEAD_TIME_DAYS`，可按团队实际覆盖；
生产根指纹通过 `--production-root-fp` 传入，`preprod/prod` 根指纹不一致直接 abort。

**两种放置位置对照**（模型与仿真在 `src/placement.mjs`，校准在 `bench/bench-cert-placement.mjs`）：

| 维度 | A：构建脚本开头校验 | B：独立准入检查（必过闸门）✅ |
|---|---|---|
| 漏检路径 | 直接调签名器的 sign-only CI 任务(6 次/年)、本地/应急手动签名(8)、旧分支旧脚本(2) 都**绕过脚本开头** | gate 是平台级独立 job / required check，签名任务 `needs` 它；三类路径全部覆盖 |
| 年漏检次数（闭式） | `16 × 30/365 = 1.315` 次 | `0` |
| 年漏检（400 年固定种子仿真年均） | `1.333`（与公式偏差 **1.33%**）；最差一年 5 次 | `0`（最差年 0） |
| 校验本身耗时（实测中位数） | 含 PEM 解析 **0.094 ms**（p95 0.256，n=2000） | gate CLI 新进程 **108.7 ms**（空 Node 启动 67.8 ms，n=15） |
| 到关键路径的新增耗时 | ≈ 0.1 ms（脚本内调用） | 独立 job 形态 ≈ `0.11s + CI 编排 15s` ≈ **15.1s**；强制第一步形态 ≈ 0.11s |
| 占典型 5 分钟构建比 | ≈ 0.00003% | **5.04%**（编排开销取 10–20s 敏感区间为 3.37%–6.70%） |
| 可绕过性 | 能：换入口、旧脚本、`|| true`、直接跑 signtool | 不能（在平台层，不随构建脚本/分支变化）；残余风险只剩 HSM 直签，由 HSM 授权与签名审计闭合 |

**排序与选型**按题目指定的两项做字典序排序 `(年漏检次数 asc, 关键路径耗时 asc)`
（`rankPlacements`）：B 的漏检为 0，A 为 1.315，第一项即分出胜负 ——
一次漏检就是一个用户装不上的发布（本次事故），而 B 多花的十几秒只占构建时长约 5%。
所以选 **B：独立准入检查，构建必须通过它才能开始**。落地形态见
`pipeline/release-pipeline.example.yml`：`cert-admission` 独立 job，
`build-windows / build-macos / build-linux` 全部 `needs: cert-admission`；
同一份 `admission-cli.mjs` 也被签名包装器在本地/应急路径首行调用，形成纵深。

### 结论 2：时间戳策略 = 必须带可信时间戳，TSA 全不可用就失败关闭，绝不跳过

**策略参数**（`src/timestamp-policy.mjs`，闭式预算见 `worstCaseBudgetMs`）：

```
3 个独立 TSA（DigiCert / Sectigo / GlobalSign）
每端点 3 次尝试（首发 + 2 次重试），单次请求超时 8s
确定性退避 1s、2s（不用随机抖动 → 同输入同结论）
外层 deadline 120s
单端最坏 = 3×8s + (1+2)s = 27s；三端最坏预算 = 81s ≤ 120s
```

行为：主 TSA 失败按退避重试，仍失败则**换下一 TSA**；全部 9 次尝试失败时抛
`TimestampUnavailableError(code='tsa_unavailable')`，发布编排拿不到时间戳记录、
构建以非零码中止并告警。代码里不存在「无时间戳签名 → 继续发布」的路径，
该不变量由 `test/timestamp-policy.test.mjs` 与 `test/release-gate.test.mjs` 锁死。

校准（`bench/bench-timestamp.mjs`，压缩参数 + mock TSA + 真实短定时器）：
主 TSA 前两次失败、第三次成功的路径，闭式耗时 `3×15ms + 20ms + 40ms = 105ms`，
实测 `107.8ms`，偏差 **2.65%**；全挂场景 9 次尝试后正确 abort。

**时间戳如何救回已发布包**：对已签名包做验证时，证书是否过期看**时间戳时刻**是否落在
证书 `[notBefore, notAfter]` 内，而不是看验证当天。`evaluateTimestampedSignature`
实现这条语义：时间戳缺失/ token 非法/ TSA 不在可信列表/ 未来偏移超 5 分钟 /
时间戳晚于证书到期，一律 abort；时间戳锚在窗口内则即使验证时证书已过期仍 admit
（测试：证书到期后 200 天验证、时间戳签在到期前 10 天 → 通过）。
生产环境这一层由 `signtool /tr /td`、`codesign --timestamp` 与平台验签原生完成，
本模块提供可测试的策略与判定口径；RFC3161 请求 DER 构造器 `buildTimestampRequest`
与 HTTP 传输 `rfc3161Request` 也已给出。

### 结论 3：多平台签名流程 = 统一准入骨架 + 平台适配器；macOS 公证按小时长等；预发布同生产链

三个平台一套骨架：**准入 gate → 签名（带时间戳）→ 平台公证/仓库签名 → 验签回执 → 汇总发布**，
每一步通过可注入 runner 执行，任一步失败即 fail-closed 出 `aborted` 回执
（`src/platform-flow.mjs`，测试用内存 mock，Linux 环境零外部依赖跑通全流程）。

- **Windows（Authenticode）**：
  `signtool sign /fd SHA256 /td SHA256 /tr <RFC3161 TSA> /f <pfx> app.exe`，
  签后 `signtool verify /pa /all app.exe`。PFX 密码走环境变量（CLI 的 `--cert-pfx`
  用 `openssl pkcs12 -passin env:<VAR>` 导出证书链，密码不进命令行）。
- **macOS（codesign + 公证）**：
  `codesign --force --timestamp --options runtime --sign "Developer ID Application: ..."`
  → `codesign --verify --deep --strict` → `xcrun notarytool submit ...` 上传拿 submission id
  → **轮询等待公证结果**（`waitForNotarization`：每 60s 查一次 `notarytool info`，
  上限 **4 小时**；CI job 超时设 **6 小时** > 4h + 收尾）→ accepted 后
  `stapler staple` + `stapler validate` + `spctl -a -vvv -t execute`；
  rejected/invalid 立即拉 `notarytool log` 并中止。
  校准（`bench/bench-platform.mjs`，压缩轮询）：12 次轮询路径闭式 `12×2ms + 11×25ms = 299ms`，
  实测 `307.8ms`，偏差 **2.95%**。虚拟时钟实证：公证真实耗时 3 小时时，4h 策略在第 **180**
  次轮询收到 accepted；而题述的「几分钟到几小时、流水线超时失败」反例——10 分钟短超时——
  在第 **11** 次轮询即 `notarization_timeout` 误杀。
- **Linux**：`sha256sum` 出校验清单 → `gpg --batch --detach-sign --armor` 分离签名 →
  `gpg --verify` → deb 走 `reprepro` / rpm 走 `rpm --addsign` 签仓库元数据。

**同链反例的硬约束**（题目里「自签测试全绿、发出去全红」）：
`evaluateChainEnvironment` 规定 `dev` 允许自签链但产物必须带 `testOnly` 且不得进发布通道；
`preprod` 与 `prod` 必须使用与生产**同一根指纹**的证书链，自签链/链不匹配在流程第 0 道
直接 abort（不执行任何平台命令）。bench 实证预发布喂自签根 → `chain_root_mismatch` 拦截。

取舍的落点：严格（30 天闸门 + 强制时间戳 + 多 TSA + 长等公证 + 同链）让构建多花秒级到
十几秒、并依赖外部 TSA/Apple 服务，但所有外部依赖都有重试/故障转移/长等预算，
且任何外部不可用的默认动作是**中止发布**而不是发出装不上的包。

---

## 确定性：同一个包重签两次，结论一致

- 所有判定函数都是纯函数，时间经 `now` 注入，输出为普通 JSON；同输入同 `now` 评估任意次
  `deepEqual`（`test/release-gate.test.mjs` 与 bench 均验证）。
- 同一包内容用同一密钥重签两次、分别挂不同 TSA/不同时刻但都合法的时间戳，
  `stableConclusion`（只保留 `decision` 与各检查的 `ok/reason/status`，剔除签名值、
  时间戳时刻、TSA 标识等载荷）`deepEqual` —— 两次结论都是 `admit`；
  若其中一次缺时间戳，则结论不同且那次 `abort`（反例对照）。
- 准入 CLI 对同一证书同一 `--now` 跑两次，stdout 逐字节一致（bench 校验）。

## 文件地图

| 文件 | 作用 |
|---|---|
| `src/signature.mjs` | 原有摘要/签名/时间窗/版本比较（未改，12 个原测试全保留） |
| `src/cert-policy.mjs` | 结论 1：30 天阈值公式、X.509 解析、单证/整链判定、环境-同链约束 |
| `src/placement.mjs` | 两种校验位置的覆盖矩阵、漏检闭式模型 + 固定种子仿真、耗时模型、排序选型 |
| `src/timestamp-policy.mjs` | 结论 2：TSA 故障转移/有界重试/失败关闭、RFC3161 DER 构造、时间戳锚定判定 |
| `src/platform-flow.mjs` | 结论 3：三平台命令计划、公证长等状态机、可注入 runner 的统一流程执行器、流水线 YAML 片段 |
| `src/release-gate.mjs` | 聚合准入：`evaluateBuildAdmission` / `evaluateSignedPackage` / `stableConclusion` |
| `src/admission-cli.mjs` | 独立准入检查 CLI（`--chain/--cert/--cert-pfx`、`--now`、`--threshold-days`、`--environment`、`--production-root-fp`），退出码 0/2/1 |
| `pipeline/release-pipeline.example.yml` | 可直接参考的 CI 流水线样例（独立 gate job + needs + macOS 6h 超时） |
| `test/*.test.mjs` | 51 个新自检用例（边界、真实证书链、CLI 子进程、故障转移、长等、重签确定性） |
| `test-helpers/certs.mjs` | 用本机 openssl 生成真实 root/中间/leaf 链与自签证的夹具（无外部服务） |
| `bench/bench-cert-placement.mjs` | 结论 1 校准：阈值精确性、漏检公式 vs 400 年仿真（1.33%）、CLI/判定耗时、双跑一致 |
| `bench/bench-timestamp.mjs` | 结论 2 校准：81s 预算、故障转移耗时公式 vs 实测（2.65%）、全挂 fail-closed |
| `bench/bench-platform.mjs` | 结论 3 校准：轮询耗时（2.95%）、3h 长等 vs 10min 误杀、三平台 mock 流程、重签一致性 |

## 生产接入备注

1. 把 `admission-cli.mjs` 放到流水线第一个**独立必过 job**（或保护分支 required status check），
   证书以 CI secret 注入 PEM 链；PFX/P12 先用 `openssl pkcs12 -in x.pfx -nokeys -certfile chain.pem`
   导出完整链再校验。
2. 告警接 gate 的非零退出（webhook/飞书/邮件），告警内容带 `remainingWholeDays` 与原因；
   阈值调整走 `CERT_LEAD_TIME_DAYS` 公式评审，改阈值即改提前量。
3. Windows/macOS 的真实签名与时间戳由 `signtool` / `codesign`+`notarytool` 执行，
   命令行参数与本模块 `*Plan` 生成的一致；把 runner 换成 `child_process.spawn` 即可，
   策略判定与测试不需要改。
4. 预发布环境的证书 secret 必须与生产同一个（同一 CA 签发的同一链）；
   自签证书只允许出现在本机单元测试，且测试产物不得上传发布通道。
