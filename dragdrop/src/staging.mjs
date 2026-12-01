// 复制/移动语义：系统桌面把文件路径拖放默认按「移动」处理，
// 而 Electron startDrag 的 DragItem 只有 file/files/icon，没有 effectAllowed 字段可声明操作类型。
// 要保证本应用的语义是「复制」（用户原文件不被移走），源端先把文件暂存一份，
// 让系统去移动暂存副本，原文件始终保留；拖放结束清理暂存。

// 生成确定的暂存路径：同一次拖拽重放走同一路径，不引入随机/时间依赖
export function stagingPath(originalPath, dragId, { stagingDir = '/tmp/mini-desktop-drag' } = {}) {
  if (typeof originalPath !== 'string' || !originalPath || typeof dragId !== 'string' || !dragId) return null;
  const slash = originalPath.lastIndexOf('/');
  const name = slash >= 0 ? originalPath.slice(slash + 1) : originalPath;
  if (!name) return null;
  return `${stagingDir.replace(/\/$/, '')}/${dragId}__${name}`;
}

// 暂存计划：复制语义永远先暂存；移动语义直接给原路径（调用方负责权限与确认）
export function planStaging(originalPath, dragId, { semantics = 'copy', stagingDir } = {}) {
  const staged = stagingPath(originalPath, dragId, stagingDir ? { stagingDir } : {});
  if (!staged) return { ok: false, reason: 'bad_input' };
  if (semantics === 'move') {
    return { ok: true, semantics: 'move', dragPath: originalPath, cleanupAfterDrop: false };
  }
  return { ok: true, semantics: 'copy', sourcePath: originalPath, dragPath: staged, cleanupAfterDrop: true };
}

// 拖放结束后的清理判定：仅暂存副本可删，原文件永不由此流程删除
export function cleanupTargets(plan) {
  if (!plan?.ok || !plan.cleanupAfterDrop) return [];
  return [plan.dragPath];
}
