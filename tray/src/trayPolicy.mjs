
// 托盘菜单在「主窗口最小化且隐藏」时被系统吞掉的绕行策略。
// 本模块只做决策，不碰系统 API：输入各版本的实测数据，输出每版本走哪条路。
// 判据全部来自实测，版本号只是实测结论的索引，不做版本号猜测。

export const RATIO_THRESHOLD = 0.5;

// 脏办法的等待时长上界：一次消息循环周期乘二
export function latencyBound(loopPeriodMs) {
  return loopPeriodMs * 2;
}

// 单版本菜单能打开的比例；没有试验数据时返回 null，交由调用方按数据不足处理
export function openRatio(trials) {
  if (!trials || !trials.total) return null;
  return trials.opened / trials.total;
}

// 单版本决策。result 字段：
//   version          系统版本号
//   hidden           隐藏窗口状态下的点击试验 { opened, total }
//   delivery         系统是否仍向不可见窗口投递消息 { normal, powerSaver }
//   loopPeriodMs     实测的消息循环周期（取观测到的最大值）
// options:
//   tolerableLatencyMs      用户能忍受的点击延迟
//   independentTimerAvailable 是否具备独立线程/进程级定时器（同线程定时器在循环冻结时不触发，不算）
export function decideVersion(result, options) {
  const { tolerableLatencyMs, independentTimerAvailable = false } = options;
  const ratio = openRatio(result.hidden);

  // 数据不足的未知版本：走最保守的原生回调，不赌「新版已修复」
  if (ratio === null) {
    return { version: result.version, strategy: 'nativeCallback', reasons: ['insufficient_data'] };
  }

  // 比例不低于一半：原生菜单本身可用，不需要绕行
  if (ratio >= RATIO_THRESHOLD) {
    return { version: result.version, strategy: 'none', reasons: ['native_menu_works'] };
  }

  // 延迟上界必须严格小于可忍受延迟，等于也算超标
  const bound = latencyBound(result.loopPeriodMs);
  if (!(bound < tolerableLatencyMs)) {
    return { version: result.version, strategy: 'nativeCallback', reasons: ['latency_bound_exceeded'], latencyBoundMs: bound };
  }

  // 正常模式下系统就不给隐藏窗口投递消息：一像素窗口的前提不成立
  if (!result.delivery?.normal) {
    return { version: result.version, strategy: 'nativeCallback', reasons: ['message_delivery_broken'] };
  }

  // 省电模式冻结隐藏窗口的消息循环：一像素窗口会失效，必须加独立定时器兜底
  if (!result.delivery.powerSaver) {
    if (!independentTimerAvailable) {
      return { version: result.version, strategy: 'nativeCallback', reasons: ['frozen_in_power_saver', 'no_independent_timer'] };
    }
    return { version: result.version, strategy: 'onePixelWithTimerFallback', reasons: ['frozen_in_power_saver'] };
  }

  return { version: result.version, strategy: 'onePixel', reasons: [] };
}

// 影响面：受影响（隐藏状态下打开比例低于一半）的版本数 / 总测试版本数
export function impactCoverage(results) {
  const affected = results.filter((r) => {
    const ratio = openRatio(r.hidden);
    return ratio !== null && ratio < RATIO_THRESHOLD;
  }).length;
  return { affected, total: results.length, ratio: results.length ? affected / results.length : null };
}

// 汇总：版本号 -> 策略的闸门表 + 影响面。未知版本统一按 nativeCallback 处理。
export function buildPolicy(results, options) {
  const gate = new Map(results.map((r) => [r.version, decideVersion(r, options)]));
  return {
    gate,
    impact: impactCoverage(results),
    unknownVersionStrategy: 'nativeCallback',
  };
}
