
// 撤销栈：入栈、撤销、重做、合并、上限
export function createStack({ limit = 100 } = {}) {
  let done = [];
  let undone = [];
  return {
    push(action) {
      done.push(action);
      // 新的操作会让已有的重做记录作废，这是撤销栈的语义
      undone = [];
      if (done.length > limit) done.shift();
      return { depth: done.length };
    },
    undo() {
      const a = done.pop();
      if (!a) return { ok: false, reason: "empty" };
      undone.push(a);
      return { ok: true, action: a };
    },
    redo() {
      const a = undone.pop();
      if (!a) return { ok: false, reason: "empty" };
      done.push(a);
      return { ok: true, action: a };
    },
    get depth() { return done.length; },
    get redoable() { return undone.length; },
    clear() { done = []; undone = []; },
  };
}

// 合并：连续输入同一位置应当合并成一步，否则撤销一次只退一个字符
export function mergeable(a, b, { windowMs = 500 } = {}) {
  if (!a || !b) return false;
  if (a.type !== b.type) return false;
  if (a.target !== b.target) return false;
  return Math.abs(b.at - a.at) <= windowMs;
}
