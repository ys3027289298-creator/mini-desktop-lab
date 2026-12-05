
// 输入法：组合状态、候选窗定位、阻止回车提交
export function state(event) {
  if (event.type === 'compositionstart') return { composing: true, shouldCommit: false };
  if (event.type === 'compositionend') return { composing: false, shouldCommit: true };
  return { composing: null };
}

// 回车：输入法选词时的回车不能当成提交，否则用户一选词表单就发出去了
export function enterAction(composing, { submitOnEnter = true } = {}) {
  if (composing) return { action: 'ignore', reason: 'composing' };
  return submitOnEnter ? { action: 'submit' } : { action: 'newline' };
}

// 候选窗位置：跟随光标，靠近屏幕底部要翻到上方
export function candidatePos(caret, viewport, { height = 220 } = {}) {
  const below = caret.y + caret.height;
  if (below + height <= viewport.height) return { y: below, above: false };
  return { y: Math.max(0, caret.y - height), above: true };
}

// 长度校验：组合期间的中文还没上屏，不能按输入框的当前值判断
export function effectiveLength(value, composingText) {
  return String(value ?? '').length + String(composingText ?? '').length;
}
