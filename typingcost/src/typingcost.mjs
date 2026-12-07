// 输入成本度量：这类问题工单里看不到——用户不投诉，直接换工具，所以只能靠实验量出来
// 实验设计：同一批人、同一张表单、同样的金额，只换排序方案，记录退格与翻页

// 汇总一轮实验：退格按笔均摊，人越多单个人的偶然抖动影响越小
export function summarize(entries, { people = 1 } = {}) {
  const records = entries ?? [];
  const backspaces = records.reduce((n, r) => n + (r.backspaces ?? 0), 0);
  const items = records.reduce((n, r) => n + (r.items ?? 0), 0);
  return {
    people,
    entries: records.length,
    items,
    backspaces,
    perItem: items > 0 ? backspaces / items : 0,
  };
}

// 两组方案对比：除了差值，倍数才是实验里那个九倍差距的原始形态
export function compare(a, b) {
  const delta = a.perItem - b.perItem;
  return {
    delta,
    ratio: b.perItem > 0 ? a.perItem / b.perItem : (a.perItem > 0 ? Infinity : 1),
    improved: delta > 0,
  };
}

// 候选落在第几屏（从 0 起）；实验前金额数字在第七页之后，退格基本花在翻页上
export function pageOf(index, pageSize = 5) {
  return Math.floor(index / pageSize);
}

// 翻页成本：每翻一屏多按一次翻页键，首屏成本为 0
export function pageCost(index, pageSize = 5) {
  return pageOf(index, pageSize);
}

// 静默流失：走掉的人不会回来开工单，访谈才能问出来
// 工单量不变不代表没问题——还在反馈的人，往往是没得选、走不掉的人
export function silentChurn({ people = 0, left = 0, tickets = 0 } = {}) {
  if (people <= 0) return { leftRate: 0, visible: 0, silent: 0 };
  const leftRate = left / people;
  return {
    leftRate,
    visible: tickets,
    silent: left - tickets,
  };
}
