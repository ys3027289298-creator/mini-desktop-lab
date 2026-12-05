
// 输入法：组合状态、候选窗定位、阻止回车提交

// 组合结束后仍忽略回车的时间窗。
// 各平台事件顺序不一致：有的先 compositionend 再派发回车的 keydown，
// 有的反过来。窗口按事件派发的最大延迟取 100ms，覆盖两种顺序。
export const ENTER_GRACE_MS = 100;

export function state(event) {
  if (event.type === 'compositionstart') return { composing: true, shouldCommit: false };
  if (event.type === 'compositionend') return { composing: false, shouldCommit: true };
  return { composing: null };
}

// 组合状态的判断依据：事件自带的 isComposing 为准，keyCode 229 兜底
// （部分平台组合期间的 keydown 只给 229，不带 isComposing）
export function isComposingEvent(event) {
  return Boolean(event?.isComposing) || event?.keyCode === 229;
}

// 回车：组合期间、以及组合刚结束的时间窗内，一律不当作提交；
// 否则用户按回车确认候选词时表单就被发出去了
export function enterAction(composing, {
  submitOnEnter = true,
  sinceCompositionEnd = Infinity,
  graceMs = ENTER_GRACE_MS,
} = {}) {
  if (composing) return { action: 'ignore', reason: 'composing' };
  if (sinceCompositionEnd < graceMs) return { action: 'ignore', reason: 'grace' };
  return submitOnEnter ? { action: 'submit' } : { action: 'newline' };
}

// 候选窗位置：跟随光标，靠近屏幕底部要翻到上方
export function candidatePos(caret, viewport, { height = 220 } = {}) {
  const below = caret.y + caret.height;
  if (below + height <= viewport.height) return { y: below, above: false };
  return { y: Math.max(0, caret.y - height), above: true };
}

// 长度校验口径：只算已上屏的文字，组合中的拼音不计入长度限制；
// 需要展示总长（含组合中文字）时才传 countComposing
export function effectiveLength(value, composingText, { countComposing = false } = {}) {
  const committed = String(value ?? '').length;
  return countComposing ? committed + String(composingText ?? '').length : committed;
}
