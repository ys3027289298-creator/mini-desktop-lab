
// 编辑器：撤销栈、光标保持、输入合并、脏标记、自动保存

// 光标区间：裸数字按折叠光标处理，越界一律夹回文档范围
function normalizeCursor(cursor, length) {
  const start = clamp(cursor?.start ?? cursor ?? 0, length);
  const end = clamp(cursor?.end ?? start, length);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}
function clamp(pos, length) {
  if (!Number.isFinite(pos)) return 0;
  return Math.min(Math.max(Math.trunc(pos), 0), length);
}

// 历史项 = 内容 + 快照时刻的光标区间。
// 压入时接受裸字符串（光标默认在文档末尾）或完整条目，取出时结构固定。
function normalizeEntry(entry) {
  if (typeof entry === 'string') {
    return { content: entry, cursor: normalizeCursor(entry.length, entry.length) };
  }
  const content = String(entry.content ?? '');
  return { content, cursor: normalizeCursor(entry.cursor, content.length) };
}

// 编辑描述：一次插入/删除发生的位置与长度，纯插入时 removed 为 0
function normalizeEdit(edit) {
  return {
    at: Math.max(Math.trunc(edit?.at ?? 0), 0),
    removed: Math.max(Math.trunc(edit?.removed ?? 0), 0),
    inserted: String(edit?.inserted ?? ''),
  };
}

// 语义边界：空白或标点。连续输入遇到这类字符就断开一个撤销步，
// 因此「hello world」按词撤销，而不是整段一次抹掉。
export function isBoundaryChar(ch) {
  if (!ch) return false;
  return /\s/u.test(ch) || /\p{P}/u.test(ch);
}

// 两次编辑能否并入同一个撤销步：
// 只合并相邻的纯插入（删除、替换、多字符粘贴各自独立成步），
// 且新插入的字符不在语义边界上。
export function canCoalesceEdit(prev, next) {
  if (!prev || !next) return false;
  if (prev.removed !== 0 || next.removed !== 0) return false;
  if (!prev.inserted || !next.inserted) return false;
  if (prev.at + prev.inserted.length !== next.at) return false;
  return !isBoundaryChar(next.inserted[next.inserted.length - 1]);
}

// 撤销栈存全量快照：撤销是 O(1) 直接换回，代价是每项都持有整段文本。
// 另一种实现是操作日志 + 反向操作（省内存但回放有成本），这里取前者。
export function createHistory({ limit = 100 } = {}) {
  const stack = [];
  let index = -1;
  // 当前撤销步正在合并的编辑；null 表示下一步必须新开
  let groupEdit = null;

  // 外部修改（文件被别的程序改动后重新加载）：旧栈里的快照已不属于
  // 当前文档，再撤销会把别人的改动一起抹掉，必须清空撤销/重做栈。
  function reset(entry = null) {
    stack.length = 0;
    index = -1;
    groupEdit = null;
    if (entry !== null) {
      stack.push(normalizeEntry(entry));
      index = 0;
    }
    return stack[index] ?? null;
  }

  // 显式成步：粘贴、程序化修改、跨语义边界时直接压入，不参与合并
  function push(entry) {
    stack.length = index + 1;
    stack.push(normalizeEntry(entry));
    if (stack.length > limit) stack.shift();
    index = stack.length - 1;
    groupEdit = null;
    return stack[index];
  }

  // 按键级编辑：相邻的连续字符输入并入同一步，边界处自动断开
  function record(entry, edit) {
    const next = normalizeEntry(entry);
    const e = normalizeEdit(edit);
    const last = stack[index];
    if (last && groupEdit && canCoalesceEdit(groupEdit, e)) {
      stack[index] = next;
      groupEdit = {
        at: groupEdit.at,
        removed: 0,
        inserted: groupEdit.inserted + e.inserted,
      };
      return { entry: stack[index], merged: true };
    }
    push(next);
    groupEdit = e;
    return { entry: stack[index], merged: false };
  }

  return {
    push,
    record,
    reset,
    undo() {
      if (index <= 0) return null;
      index--;
      groupEdit = null;
      return stack[index];
    },
    redo() {
      if (index >= stack.length - 1) return null;
      index++;
      groupEdit = null;
      return stack[index];
    },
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
