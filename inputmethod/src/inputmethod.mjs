
// 输入法：候选、上屏、组合、切换
export function composing(text, cursor) {
  return { text, cursor: Math.max(0, Math.min(cursor, text.length)), inComposition: text.length > 0 };
}

// 上屏：组合串确认之后要整体插入，不能逐字插入，否则撤销粒度会碎掉
export function commit(value, composingText, cursor) {
  const before = value.slice(0, cursor);
  const after = value.slice(cursor);
  return { value: before + composingText + after, cursor: cursor + composingText.length, cleared: true };
}

// 候选：候选数量由设置定出，选中的候选要能翻页
export function page(candidates, { size = 5, page: p = 0 } = {}) {
  const start = p * size;
  return { items: candidates.slice(start, start + size), hasPrev: p > 0, hasNext: start + size < candidates.length };
}

// 切换：中英文切换要保留未上屏的组合串，不能直接丢掉
export function switchMode(state, mode) {
  return { mode, composing: state.composing ?? "", kept: (state.composing ?? "").length > 0 };
}
