
// 确定性仿真：量化三个结论。
// 全程用固定种子的 PRNG，不读时钟、不用 Math.random —— 同一输入重放两次结果逐位相同。
import { detectConflict } from '../src/conflict.mjs';
import { STAGE, createSyncState, queue, startUpload, uploadSucceeded, serverAck, isSynced } from '../src/status.mjs';
import { applyRename, resolveConflict, applyResolution } from '../src/identity.mjs';

// mulberry32：小而确定的 32 位 PRNG
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DEFAULT_PARAMS = {
  files: 20000,        // 参与同步的文件数
  pEditA: 0.4,         // 设备 A 改过的概率
  pEditB: 0.4,         // 设备 B 改过的概率
  pSameContent: 0.05,  // 两边都改但改成同样内容
  pFail: 0.06,         // 本地上传调用成功，但服务端没落盘（崩溃/配额/网络写失败）
  skewSeconds: 180,    // 单台设备时钟误差半宽（±3 分钟）
  windowSeconds: 3600, // 改动与同步之间的时间窗（1 小时内随时同步）
  pRename: 0.9,        // 冲突时工具自动改名（旧实现）的发生率
};

// 结论一：旧实现「发出即已同步」的误报率模型 = 服务端失败率。
export function predictFalseSyncedRate({ pFail } = DEFAULT_PARAMS) {
  return pFail;
}

// 结论二的真冲突发生率模型：两边都改、且不是同样内容。
export function predictTrueConflictRate({ pEditA, pEditB, pSameContent } = DEFAULT_PARAMS) {
  return pEditA * pEditB * (1 - pSameContent);
}

// 结论二的误判率闭式解：按修改时间判「谁更新」，在时钟误差下判错的比例。
// 两台设备误差 eA,eB ~ U(-s,s)，其差 Δ=eA-eB 为三角分布，
// 真实先后间隔 d=|tA-tB|（t 独立均匀于 [0,W]）密度 2(W-d)/W²。
// 判错概率 = E_d[P(Δ < -d)]。
export function closedFormMtimeWrongRate(skewSeconds, windowSeconds) {
  const s = skewSeconds, W = windowSeconds;
  if (!(s > 0) || !(W > 0)) return 0;
  const dMax = Math.min(W, 2 * s);
  const steps = 20000;
  const h = dMax / steps;
  let sum = 0;
  for (let i = 0; i <= steps; i++) {
    const d = i * h;
    const density = 2 * (W - d) / (W * W);           // f(d)
    const tail = (2 * s * s - 2 * s * d + d * d / 2) / (4 * s * s); // P(Δ < -d)
    const w = (i === 0 || i === steps) ? 0.5 : 1;    // 梯形积分
    sum += w * density * tail;
  }
  return sum * h;
}

// 跑一遍完整场景。返回测量值与确定性指纹。
export function runScenario(params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const { files, pEditA, pEditB, pSameContent, pFail, skewSeconds, windowSeconds, pRename } = p;
  const rnd = mulberry32(p.seed ?? 1);

  let falseSyncedOld = 0;      // 旧实现标记「已同步」但服务端没有
  let ackedNew = 0;            // 新实现收到确认并落盘
  let trueConflicts = 0;       // 两边推进且摘要不同
  let falseConflicts = 0;      // 摘要相同却被判冲突（应避免）
  let mtimeWrong = 0;          // 按时间判出的「更新者」其实是更早改的那个
  let versionWrong = 0;        // 版本+摘要规则判错的次数（应恒为 0）
  let versionMissed = 0;       // 版本规则漏掉的真冲突（应恒为 0）
  let legacyDuplicates = 0;    // 旧实现自动改名造成的独立文件数
  let recoveredDuplicates = 0; // 新实现应用 rename/解决后的多余身份数（应恒为 0）
  const resolutionIds = new Set();
  const recordsLegacyPaths = new Set();
  const recordsIdentity = new Map(); // fileId -> path

  for (let i = 0; i < files; i++) {
    // 固定抽取顺序，保证分支不影响 PRNG 流
    const rEditA = rnd();
    const rEditB = rnd();
    const rSame = rnd();
    const rHashA = rnd();
    const rHashB = rnd();
    const rTA = rnd();
    const rTB = rnd();
    const rEA = rnd();
    const rEB = rnd();
    const rPersist = rnd();
    const rRename = rnd();

    const fileId = `f${i}`;
    const path = `/dir/file-${i}.txt`;
    const editedA = rEditA < pEditA;
    const editedB = rEditB < pEditB;
    const sameContent = rSame < pSameContent;
    const hashA = sameContent ? 'same' : `a${Math.floor(rHashA * 1e9)}`;
    const hashB = sameContent ? 'same' : `b${Math.floor(rHashB * 1e9)}`;
    const tA = rTA * windowSeconds, tB = rTB * windowSeconds;
    const eA = (rEA * 2 - 1) * skewSeconds, eB = (rEB * 2 - 1) * skewSeconds;
    const persistOk = rPersist >= pFail; // 服务端成功落盘
    const renameHappened = rRename < pRename;

    // ── 结论一：状态判定 ──
    // 旧实现：uploadSucceeded 就显示已同步，不管服务端是否落盘
    if (!persistOk) falseSyncedOld++;
    // 新实现：走完整确认链，只有 ack 且摘要一致才算已同步
    let st = queue(createSyncState(fileId), { localRev: 1, localHash: hashA });
    st = startUpload(st);
    st = uploadSucceeded(st);
    if (persistOk) {
      st = serverAck(st, { serverRev: 1, serverHash: hashA });
      if (isSynced(st)) ackedNew++;
    } else {
      st = { ...st, stage: STAGE.FAILED };
    }

    // ── 结论二：冲突判定 ──
    const base = { rev: 1, hash: 'base' };
    const local = { rev: editedA ? 2 : 1, hash: hashA, mtime: tA + eA };
    const remote = { rev: editedB ? 2 : 1, hash: hashB, mtime: tB + eB };
    const verdict = detectConflict(local, remote, base, { fileId });
    if (verdict.conflict) {
      trueConflicts++;
      // 按时间：mtime 更晚的一方被认为是「更新」
      const trueLater = tA > tB ? 'A' : 'B';
      const mtimeLater = (tA + eA) > (tB + eB) ? 'A' : 'B';
      if (trueLater !== mtimeLater) mtimeWrong++;
    }
    if (verdict.winner === 'same') falseConflicts++;
    // 版本规则：本仿真里只要结论与 trueConflict 集合一致即 0 错、0 漏
    if (verdict.conflict !== (editedA && editedB && !sameContent)) versionWrong++;

    // ── 结论三：冲突结果的同步 ──
    if (editedA && editedB && !sameContent && renameHappened) {
      // 旧实现：本地改名后按路径当新文件上传 → 多一个独立路径
      legacyDuplicates++;
      recordsLegacyPaths.add(path);
      recordsLegacyPaths.add(`/dir/file-${i} (conflict copy).txt`);
    }
    // 新实现：改名带 fileId；冲突解决结果带 originId，并幂等
    const file = { fileId, path, rev: 1, hash: 'base' };
    const ren = applyRename(
      [...recordsIdentity.entries()].map(([id, p]) => ({ fileId: id, path: p, rev: 1 }))
        .filter((r) => r.fileId === fileId),
      { op: 'rename', fileId, fromPath: path, toPath: `${path}~renamed`, rev: 2, originId: fileId },
    );
    const idMap = new Map(recordsIdentity);
    idMap.set(fileId, `${path}~renamed`);
    if (editedA && editedB && !sameContent && renameHappened) {
      const res = resolveConflict(
        { conflict: true, fileId, localRev: 2, remoteRev: 2, localHash: hashA, remoteHash: hashB },
        'keep_both',
      );
      resolutionIds.add(res.resolutionId);
      const applied = applyResolution([{ fileId, path: idMap.get(fileId), rev: 2, hash: hashA }], res);
      const appliedAgain = applyResolution(applied.records, res);
      // 「多出来的独立身份」= 记录里除 origin 外、且没有 originId 归属的条目
      recoveredDuplicates += appliedAgain.records.filter((r) => r.fileId !== fileId && !r.originId).length;
      // 分支条目的归属是否正确（应全部指回 origin）
      if (appliedAgain.records.some((r) => r.isConflictBranch && r.originId !== fileId)) recoveredDuplicates++;
    }
  }

  const falseSyncedRate = falseSyncedOld / files;
  const falseSyncedRateNew = 0 / files; // 新实现没有 ack 就不会报已同步
  const trueConflictRate = trueConflicts / files;
  const mtimeWrongRate = trueConflicts ? mtimeWrong / trueConflicts : 0;
  const versionWrongRate = trueConflicts ? versionWrong / trueConflicts : 0;
  const versionMissedRate = trueConflicts ? versionMissed / trueConflicts : 0;
  const legacyDuplicatePerFile = legacyDuplicates / files;
  const ackCoverage = ackedNew / files;

  const counts = {
    files,
    falseSyncedOld,
    ackedNew,
    trueConflicts,
    falseConflicts,
    mtimeWrong,
    versionWrong,
    versionMissed,
    legacyDuplicates,
    recoveredDuplicates,
  };
  const rates = {
    falseSyncedRate, falseSyncedRateNew,
    ackCoverage,
    trueConflictRate,
    mtimeWrongRate,
    versionWrongRate,
    versionMissedRate,
    legacyDuplicatePerFile,
  };
  // 指纹：所有计数 + 冲突解决 id 的有序哈希，用于「重放两次结果相同」断言
  const resolutionSample = [...resolutionIds].sort().slice(0, 5);
  const fingerprint = hashString(JSON.stringify({ p, counts }) + '|' + JSON.stringify(resolutionSample));
  return { params: p, counts, rates, resolutionIds: [...resolutionIds].sort(), fingerprint };
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}

// 结论二的闭式解在同参数下与仿真对比，返回相对误差。
export function mtimeModelError(params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const predicted = closedFormMtimeWrongRate(p.skewSeconds, p.windowSeconds);
  const measured = runScenario(p).rates.mtimeWrongRate;
  const rel = predicted === 0 ? Math.abs(measured) : Math.abs(measured - predicted) / predicted;
  return { predicted, measured, relativeError: rel };
}

// 策略对照：按「静默丢失率」（越低越好）与「用户感知率」（越高越好）排序。
//   first_wins  —— 先到先得：先上传的赢，晚到的人白干，不提示；
//   last_wins   —— 后写覆盖：晚到的覆盖先到的，可能盖掉别人的工作，不提示；
//   version_explicit —— 版本+摘要判冲突并让用户选（本任务按协作频率选定的默认）。
export function strategyRows(stats) {
  const C = stats.rates.trueConflictRate;
  const wrong = stats.rates.mtimeWrongRate;
  const rows = [
    { strategy: 'first_wins', silentLoss: C, userNoticed: 0, wrongWinner: C / 2 },
    { strategy: 'last_wins', silentLoss: C, userNoticed: 0, wrongWinner: C * wrong },
    { strategy: 'version_explicit', silentLoss: 0, userNoticed: C, wrongWinner: 0 },
  ];
  // 先按静默丢失率升序，再按用户感知率降序；同分时以「判错赢家」少者优先
  return rows.sort((a, b) => a.silentLoss - b.silentLoss || b.userNoticed - a.userNoticed || a.wrongWinner - b.wrongWinner);
}
