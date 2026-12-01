// 跨窗口实现选型：三种实现各算一次跨窗口成功率与实现量，按两指标排序选一个。
// 成功率为主键（硬约束：外部目标必须可达），实现量为次键。
// 估计给工程区间与中值；native 与 hybrid 跨窗口走同一条 OS 拖放路径，成功率天然接近，
// 二者区间交叠是事实而非误差——能稳健下的结论是「网页转发出局，胜者在系统级两方案中」。
export const IMPLEMENTATIONS = [
  {
    key: 'web-forward',
    name: '网页接口 + 主进程转发',
    crossWindowSuccess: { mid: 0.15, low: 0.1, high: 0.25, midpoint20: [0.12, 0.18] },
    effortDevDays: { mid: 4, low: 3, high: 5, midpoint20: [3.2, 4.8] },
    note: 'HTML5 DnD 仅在本页面有效；外部应用/桌面收不到，主进程转发也无法合成系统级拖放',
  },
  {
    key: 'native',
    name: '纯系统级拖拽 (startDrag)',
    crossWindowSuccess: { mid: 0.85, low: 0.68, high: 1.0, midpoint20: [0.68, 1.0] },
    effortDevDays: { mid: 12, low: 9, high: 15, midpoint20: [9.6, 14.4] },
    note: '经 OS 拖放协议，外部目标可达；窗口内拖拽也被重写成系统级，未保存的内存数据须先落盘',
  },
  {
    key: 'hybrid',
    name: '混合：窗口内网页接口，跨窗口降级系统级',
    crossWindowSuccess: { mid: 0.88, low: 0.7, high: 1.0, midpoint20: [0.704, 1.0] },
    effortDevDays: { mid: 15, low: 12, high: 18, midpoint20: [12, 18] },
    note: '跨窗口同样走 startDrag；native 不可用（Wayland 异常/startDrag 抛错）时，本应用窗口可经 IPC 兜底，外部目标仍不可达',
  },
];

// 排序：成功率降序，成功率相同则实现量升序
export function rank(impls = IMPLEMENTATIONS) {
  return [...impls].sort((a, b) => {
    if (b.crossWindowSuccess.mid !== a.crossWindowSuccess.mid) return b.crossWindowSuccess.mid - a.crossWindowSuccess.mid;
    return a.effortDevDays.mid - b.effortDevDays.mid;
  });
}

export function chooseImplementation(impls = IMPLEMENTATIONS) {
  return rank(impls)[0];
}

// 单条拖拽的运行时路由：窗口内走高保真网页路径，跨窗口/外部目标走系统级
export function routeDrag({ sameWindow, targetExternal }) {
  if (sameWindow && !targetExternal) return { path: 'web-dnd', reason: 'same-window' };
  return { path: 'native-start-drag', reason: targetExternal ? 'external-target' : 'cross-window' };
}
