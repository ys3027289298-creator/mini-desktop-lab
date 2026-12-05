
// 编辑器：撤销栈、光标保持、脏标记、自动保存
export function createHistory({ limit = 100 } = {}) {
  const stack = [];
  let index = -1;
  return {
    push(state) {
      stack.length = index + 1;
      stack.push(state);
      if (stack.length > limit) { stack.shift(); } else { index++; }
      if (stack.length > limit) index = stack.length - 1;
      return index;
    },
    undo() { if (index <= 0) return null; index--; return stack[index]; },
    redo() { if (index >= stack.length - 1) return null; index++; return stack[index]; },
    get current() { return stack[index] ?? null; },
    get size() { return stack.length; },
    get canUndo() { return index > 0; },
    get canRedo() { return index < stack.length - 1; },
  };
}

// 光标：编辑后按「插入长度」修正位置，删除时不能越界
export function adjustCursor(cursor, { at, removed = 0, inserted = 0 }) {
  // 编辑发生在光标之后，光标不动
  if (at > cursor) return cursor;
  // 光标之前的改动：删掉的往前移、插入的往后移，
  // 但不能跑到编辑区之前。注意不能用 at + inserted 做上界，
  // 那会把光标拉回到编辑区内部。
  const next = cursor - removed + inserted;
  return Math.max(at, next);
}

// 自动保存：改动后等一会再存，连续改动只存一次；失焦要立刻存
export function createAutosave({ delayMs = 1000, now = () => Date.now() } = {}) {
  let dirtyAt = null, saved = null;
  return {
    touch() { dirtyAt = now(); },
    tick() {
      if (dirtyAt === null) return { saved: false };
      if (now() - dirtyAt < delayMs) return { saved: false, pending: true };
      saved = dirtyAt; dirtyAt = null;
      return { saved: true };
    },
    flush() { if (dirtyAt === null) return { saved: false }; saved = dirtyAt; dirtyAt = null; return { saved: true, forced: true }; },
    get dirty() { return dirtyAt !== null; },
    get lastSavedAt() { return saved; },
  };
}
