
// 多窗口协调：窗口关系、广播、状态同步、关闭联动
//
// 从属关系必须显式声明，不能靠窗口标题或创建顺序推断：
//   生命周期(子) = min(生命周期(父), 生命周期(子))
// 但子窗口分两类，由窗口的作用在创建时定出：
//   follow  —— 随父关闭（对话框、工具面板等附属窗）
//   promote —— 父关闭后提升为独立窗口（独立预览窗等用户主动保留的窗）
export const CLOSE_POLICY = { FOLLOW: 'follow', PROMOTE: 'promote' };

export function createWindowManager() {
  const wins = new Map();
  return {
    create(id, { parent = null, closePolicy = null, keepsAlive = true } = {}) {
      if (wins.has(id)) return { ok: false, reason: 'exists' };
      if (parent !== null) {
        if (!wins.has(parent)) return { ok: false, reason: 'parent_not_found' };
        if (closePolicy !== CLOSE_POLICY.FOLLOW && closePolicy !== CLOSE_POLICY.PROMOTE) {
          return { ok: false, reason: 'missing_close_policy' };
        }
      }
      wins.set(id, { id, parent, closePolicy, keepsAlive, children: [] });
      if (parent) wins.get(parent).children.push(id);
      return { ok: true };
    },
    close(id) {
      const w = wins.get(id);
      if (!w) return { ok: false, reason: 'not_found' };
      // 关父窗口连带关 follow 后代（递归，不止一层），promote 子窗口提升为独立
      const closed = [];
      const stack = [id];
      while (stack.length) {
        const cur = stack.pop();
        const cw = wins.get(cur);
        if (!cw) continue;
        for (const childId of cw.children) {
          const child = wins.get(childId);
          if (!child) continue;
          if (child.closePolicy === CLOSE_POLICY.FOLLOW) {
            stack.push(childId);
          } else {
            child.parent = null;
            child.closePolicy = null;
          }
        }
        wins.delete(cur);
        closed.push(cur);
        if (cw.parent && wins.has(cw.parent)) {
          const p = wins.get(cw.parent);
          p.children = p.children.filter((x) => x !== cur);
        }
      }
      return { ok: true, closed };
    },
    // 退出判据：没有保活窗口才退出。隐藏的辅助窗口声明 keepsAlive:false，
    // 不参与判据——按「窗口数量为零」判断会被一个隐藏窗口卡死，永远退不出去
    shouldQuit() {
      for (const w of wins.values()) if (w.keepsAlive) return false;
      return true;
    },
    // 广播：向所有窗口发消息，可以排除来源窗口
    broadcast(msg, { except } = {}) {
      const targets = [...wins.keys()].filter((id) => id !== except);
      return { sent: targets.length, to: targets };
    },
    list() { return [...wins.keys()]; },
    get(id) { return wins.get(id) ?? null; },
  };
}

// 状态同步：任一窗口改了共享状态，其他窗口要拿到，且带版本防旧值覆盖
export function mergeState(local, incoming) {
  if (!incoming || typeof incoming.version !== 'number') return { ok: false, reason: 'bad_payload' };
  if (incoming.version <= local.version) return { ok: false, reason: 'stale' };
  return { ok: true, state: { ...local, ...incoming } };
}
