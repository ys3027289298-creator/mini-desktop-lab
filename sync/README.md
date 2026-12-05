# sync

两台机器打开同一份文件、内容不同、两边却都显示「已同步」——这不是同步慢，
是同一处语义错误在三个层面各显形一次：状态、冲突、身份。本模块把三处都落到
可运行、可测试的机制上。

- `node --test` 跑全部自检（本模块 37 例：原有 13 + 新增 24）
- `node sync/bench/bench.mjs` 跑确定性仿真并写 `sync/bench/results.json`；
  退出码 0 表示 8 条断言全过

```
sync/
├── src/
│   ├── sync.mjs        # 原有：字段级合并、退避、离线队列（行为不变）
│   ├── status.mjs      # 状态机：发出 ≠ 落盘 ≠ 已同步
│   ├── conflict.mjs    # 冲突判定：版本号 + 摘要，不用修改时间
│   └── identity.mjs    # 文件身份：改名与冲突结果都是同一文件的新修订
├── test/
│   ├── sync.test.mjs          # 原有 13 例
│   └── sync-system.test.mjs   # 新增 24 例
└── bench/
    ├── sim.mjs         # 仿真内核（固定种子 PRNG）
    ├── bench.mjs       # 跑三结论 + 断言，写 results.json
    └── results.json
```

---

## 结论一：状态按阶段推进，`已同步 = 服务端确认收到并落盘`

旧实现把状态改在**上传调用成功**的那一刻。那只证明「本地发出去成功」，服务端
是否存下、另一台机器是否收到都不由它决定。

`src/status.mjs` 的阶段链：

```
idle → queued → uploading → sent → synced
                     ↳ failed（可重试）
```

- `uploadSucceeded()` 只把状态推进到 `sent`（`displayStatus` 显示
  `awaiting-server-ack`），**绝不能在这里写 `synced`**；
- 只有 `serverAck(state, { serverRev, serverHash })` 才进入 `synced`，且要求：
  - `serverRev` 是正整数（服务端真的分配了修订号）；
  - `serverHash === localHash`（服务端落盘的摘要就是本地发出去的这份）。
    摘要不一致返回 `failed / ack_hash_mismatch`——服务端存的不是这份内容，
    不能报已同步；
- `isSynced()` 是唯一判定入口，阶段、版本号、摘要三项同时成立才算；
- `aggregateStatus()`：任一文件没有服务端确认，整体就仍是 `syncing`；
  有冲突优先显示 `conflict`，其次 `error`。

**量化**（仿真 `files=20000`，`pFail=6%` 模拟「本地调用成功但服务端没落盘」：
崩溃、配额、写盘失败）：

| 状态口径 | 误报「已同步」比例 |
|---|---:|
| 旧：上传调用成功即已同步 | **5.69%**（= 服务端失败率；仿真 1138/20000） |
| 新：服务端确认 + 摘要一致 | **0%**（没收到 ack 一律不算） |

---

## 结论二：冲突按「版本号 + 内容摘要」判，修改时间不可靠

修改时间的问题：两台机器时钟可能差几分钟；用户改完后可能过很久才同步；服务端
按「最后修改时间」保留晚的那份，早的那份被覆盖且**用户根本看不到提示**。

`src/conflict.mjs` 的规则（相对共同基版本 `base`）：

| 本地 | 远端 | 结论 |
|---|---|---|
| 未推进 | 未推进 | 无冲突，`none` |
| 推进 | 未推进 | 无冲突，本地赢 |
| 未推进 | 推进 | 无冲突，远端赢 |
| 推进 | 推进，摘要相同 | 无冲突，`same`（两边改成同样内容，合并为一条） |
| 推进 | 推进，**摘要不同** | **真冲突**，`both_advanced`，显式让用户选 |

判定键由**该文件的协作人数**决定（`conflictKey`）：

- `collaborators >= 2` → `multi`：键是 `['rev','hash']`，时间不参与；
- `collaborators <= 1` → `single`：键可以是 `['hash']`，时间只作
  `newerByMtime` 的辅助提示，**结论仍然是冲突、仍需确认**。

**量化**（仿真：`pEditA=pEditB=0.4`，`pSameContent=5%`）：

| 量 | 模型 | 仿真 |
|---|---:|---:|
| 真冲突率 `0.4 × 0.4 × 0.95` | 15.2% | **15.6%**（3120/20000） |
| 按时间判「谁更新」的判错率（±3 min 时钟误差，1 h 同步窗） | 3.25%（闭式三角分布积分） | **3.04%**（95/3120） |
| 按版本+摘要判错 / 漏判 | 0 / 0 | **0 / 0** |

闭式解与仿真相对误差 **6.3%**。敏感性（`results.json.sensitivity`）：
±1 min → 1.12%、±5 min/24 h 窗 → 0.26%，三种参数下版本规则判错率恒为 0，
结论方向不翻转。

注意时间判错的 3% 只是「两台机器都改了」里判错赢家的那一部分；真正的危害在于
**判错后静默覆盖**——另外 97% 即使判对，早的那份改动也一样消失。所以按时间
判新旧在单人文件上可以简化，但**把冲突判成「无冲突」**这一点不能接受。

---

## 结论三：冲突处理结果也是同步对象，且必须带「它原本是谁」

跨得最远的一处：冲突时工具把冲突那份**自动改名**，改名发生在本地；服务端不知道
这是同一个文件的新版本，按路径当成新文件上传，于是产生两个独立文件。

`src/identity.mjs` 用**稳定的 `fileId`** 作身份，路径只是属性：

1. `renameLocal()` 生成 `rename` 操作，携带 `fileId`、`fromPath`、`toPath`、
   `originId`；`applyRename()` 在服务端记录里按 `fileId` 命中，只改路径
   （记录数不变），并保留 `prevPath`；
2. `resolveConflict(conflict, choice)`：`keep_local` / `keep_remote` /
   `keep_both` 都产出对 **origin 文件**的一次新修订，字段 `originId`、
   `originRev`、`origins[]`（两边各自的 rev+hash）；`keep_both` 的另一份是
   `originId` 指回原文件的**分支记录**，不是无主新文件；
3. `resolutionId()` 由 `(fileId, localRev, remoteRev, localHash, remoteHash,
   choice)` 做 FNV-1a——**同一冲突同一选择重放两次得到同一个 id**；
4. `applyResolution()` 按 `originId` 落修订，并按 `lastResolutionId` 幂等：
   重复应用返回 `duplicate: true`，不重复落库；
5. `ingestUpload()` 按 `fileId` 去重：同身份旧修订被拒（`stale`），
   不会因为路径不同建第二个文件。

**量化**（仿真：冲突时自动改名发生率 90%）：

| 实现 | 每文件多出的独立文件数 |
|---|---:|
| 旧：改名后按路径上传 | **0.142**（仿真 2840 个） |
| 新：rename 带 fileId + 结果带 originId | **0**（多余无主身份 0；分支全部归属 origin） |

---

## 取舍与两种策略对照

**按什么判新旧：**

| 方案 | 实现 | 准确 | 代价 |
|---|---|---|---|
| 按修改时间 | 简单 | 差（时钟漂移 + 延迟同步） | 会丢改动 |
| 按版本链 | 准 | 好 | 要维护版本链 |

按**文件的协作频率**定：多人改的必须走版本（`chooseStrategy` 返回
`version`）；只有单人用的文件可以简化成「比摘要，时间仅提示」。
反例：冲突时总「保留本地」，用户在另一台机器上的改动会静默消失，
而他以为已经同步了。

**两种对照策略**（`strategyRows`，按「静默丢失率」升序、同分按「用户感知率」
降序，再按「判错赢家」走低）：

| 排序 | 策略 | 静默丢失率 | 用户感知率 | 判错赢家率 |
|---:|---|---:|---:|---:|
| 1（选定） | `version_explicit`：版本+摘要判冲突、显式让用户选 | **0** | **15.6%**（每个冲突都提示） | **0** |
| 2 | `last_wins` 后写覆盖 | 15.6% | 0 | 0.48% |
| 3 | `first_wins` 先到先得 | 15.6% | 0 | 7.8% |

先到先得简单但让晚到的人白干；后写覆盖省事但会盖掉别人的工作。两者都无提示，
静默丢失率相同；后写覆盖判「谁赢」更接近真实顺序，所以排在先到先得之前。
版本+摘要显式选择两项都最优，因此选它。

---

## 确定性

- 仿真用 mulberry32 固定种子，不读时钟、不用 `Math.random`；
- 同一参数重放两次，计数与指纹逐位一致（`results.json.fingerprints`）；
- `resolutionId` 是内容哈希，重放同一次冲突两次结果相同；
- `applyResolution` 幂等，重复应用不改变记录。

## API 速览

```js
// 状态（src/status.mjs）
queue / startUpload / uploadSucceeded / uploadFailed
serverAck(state, { serverRev, serverHash })   // 唯一进入 synced 的入口
isSynced(state) displayStatus(state) aggregateStatus(states, { conflicts })

// 冲突（src/conflict.mjs）
detectConflict(local, remote, base, { collaborators, fileId })
conflictMode(collaborators) conflictKey(file, { collaborators })
chooseStrategy({ collaborators, collaborationFrequency })
compareStrategies({ conflictRate, userNoticed })

// 身份（src/identity.mjs）
createFile renameLocal applyRename
resolveConflict(conflict, choice) resolutionId applyResolution
ingestUpload(records, { fileId, path, rev, hash, originId })
```
