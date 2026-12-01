
// 通知中心：权限检查时机、按类型分级、速率自适应聚合
// 所有时间来自注入的 clock() 或事件自带的 at，不读系统时钟，保证同序列可重放

// 分级策略：两个通道固定下来，业务类型只能映射进去，不能临时抬等级
export const CHANNELS = {
  transaction: { id: 'txn', importance: 4, group: 'transaction', aggregate: false, bypassDnd: true },
  marketing: { id: 'mkt', importance: 2, group: 'marketing', aggregate: true, bypassDnd: false },
};

// 类型 → 通道。交易类（含资金、安全）走高等级且永不聚合；营销类走低等级
export const TYPE_POLICY = {
  order_paid: 'transaction',
  order_shipped: 'transaction',
  refund: 'transaction',
  withdrawal: 'transaction',
  security_alert: 'transaction',
  promo: 'marketing',
  coupon: 'marketing',
  recommendation: 'marketing',
  digest: 'marketing',
};

// 三个关键数（详见 README）：
//  guideCooldownMs  权限被拒后引导跳系统设置的冷却：7 天
//  rateThreshold    营销通道聚合阈值：10 条/分钟（OEM 折叠经验区间 8–12 取中位）
//  hardLimitPerSec  AOSP 系统硬限：20 条/秒，超过直接被系统丢，先在本地拦
export const DEFAULTS = {
  guideCooldownMs: 7 * 24 * 60 * 60 * 1000,
  rateWindowMs: 60 * 1000,
  rateThresholdPerMin: 10,
  hardLimitPerSec: 20,
  triggerOccupancy: 0.7, // 占用率到 70% 才开始聚合，低负载不动手
  windowBaseMs: 30 * 1000,
  windowMaxMs: 10 * 60 * 1000,
};

// 聚合窗口反解：o = 当前速率/阈值。o 越接近 1 窗口越长，o→1 时发散，故钳到 W_max
// o 低于触发线返回 0，表示逐条发、不聚合
export function aggregationWindowMs(ratePerMin, cfg = DEFAULTS) {
  const R = cfg.rateThresholdPerMin;
  const o = Math.round((ratePerMin / R) * 1e9) / 1e9; // 消掉 0.7 之类的浮点尾巴
  if (o < cfg.triggerOccupancy) return 0;
  const w = cfg.windowBaseMs * (o / (1 - o));
  return Math.round(Math.min(w, cfg.windowMaxMs)); // 整数毫秒，避免浮点尾巴影响判定
}

export function createNotificationCenter(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const clock = options.clock ?? (() => Date.now());
  let permission = 'not-determined'; // not-determined | granted | denied
  let denialAt = null;
  let lastGuideAt = null;
  let dnd = false;

  const attempts = []; // 通过权限关、真正投递到系统的营销事件时间（速率统计口径）
  const displayed = []; // 最终显示出来的通知，含聚合摘要
  let seq = 0;
  let batch = null; // 打开中的营销聚合批次 { startAt, windowMs, events }

  function rateAt(at) {
    const since = at - cfg.rateWindowMs;
    return attempts.filter((t) => t > since && t <= at).length;
  }

  function hardLimited(at) {
    const since = at - 1000;
    return displayed.filter((n) => n.at > since && n.at <= at).length >= cfg.hardLimitPerSec;
  }

  function emit(at, channel, event) {
    displayed.push({ seq: seq++, at, channel, ...event });
  }

  function flushBatch(at) {
    if (!batch) return;
    const { events, startAt } = batch;
    emit(at, 'marketing', {
      kind: 'aggregate',
      count: events.length,
      ids: events.map((e) => e.id),
      firstAt: startAt,
      lastAt: events[events.length - 1].at,
    });
    batch = null;
  }

  return {
    // —— 权限：冷启动不申请，只在业务动作真正要发时检查 ——
    permissionState: () => permission,
    // 模拟系统授权框返回结果；真实实现对接系统 API
    requestPermission(granted, at = clock()) {
      permission = granted ? 'granted' : 'denied';
      if (!granted && denialAt === null) denialAt = at;
      return permission;
    },
    // 被拒后引导跳设置页，7 天冷却内只引导一次，避免反复打扰
    shouldGuide(at = clock()) {
      if (permission !== 'denied' || denialAt === null) return false;
      const since = lastGuideAt ?? denialAt; // 首次以拒绝时刻计时，之后以上次引导计时
      return at - since >= cfg.guideCooldownMs;
    },
    markGuided(at = clock()) {
      lastGuideAt = at;
    },
    setDnd(v) { dnd = !!v; },
    isDnd: () => dnd,

    // 投递一条事件，返回决策（纯状态推进，无副作用外发）
    push(event, at = clock()) {
      const channelName = TYPE_POLICY[event.type];
      if (!channelName) return { ok: false, reason: 'unknown_type' };
      if (permission !== 'granted') return { ok: false, reason: 'permission' };

      const channel = CHANNELS[channelName];

      // 交易类：先冲刷营销批次保证顺序，再逐条发，任何情况下不聚合
      if (channelName === 'transaction') {
        flushBatch(at);
        if (hardLimited(at)) return { ok: false, reason: 'hard_limit' };
        emit(at, 'transaction', { kind: 'single', id: event.id, type: event.type, bypassDnd: true });
        return { ok: true, displayed: true, channel: 'transaction' };
      }

      // 营销类：进入速率统计（免打扰只是系统侧静音，投递仍发生，照样占速率）
      attempts.push(at);
      if (hardLimited(at)) return { ok: false, reason: 'hard_limit' };
      if (dnd && !channel.bypassDnd) return { ok: true, displayed: false, reason: 'dnd' };

      const r = rateAt(at);
      const windowMs = aggregationWindowMs(r, cfg);

      if (windowMs === 0) {
        flushBatch(at);
        emit(at, 'marketing', { kind: 'single', id: event.id, type: event.type });
        return { ok: true, displayed: true, channel: 'marketing', aggregated: false, rate: r };
      }

      // 已有批次且窗口到期 → 先出摘要再开新批次；窗口在开批时按当时速率确定，期间固定
      if (batch && at - batch.startAt >= batch.windowMs) flushBatch(at);
      if (!batch) batch = { startAt: at, windowMs, events: [] };
      batch.events.push({ id: event.id, type: event.type, at });
      return { ok: true, displayed: false, channel: 'marketing', aggregated: true, rate: r, windowMs: batch.windowMs };
    },

    // 流结束或外部时钟到期时冲刷，摘要通知在此刻显示
    flush(at = clock()) {
      flushBatch(at);
      return displayed.length;
    },

    displayed: () => displayed.map((n) => ({ ...n })),
    displayCount: () => displayed.length,
    currentRate: (at = clock()) => rateAt(at),
  };
}

// 重放：同一条事件序列跑任意次，显示条数与内容必须完全一致
// 事件按 (at, 原始顺序) 排序，时钟由事件时间驱动，全程不接触真实时间
export function replay(events, options = {}) {
  const ordered = events
    .map((e, i) => ({ ...e, _i: i }))
    .sort((a, b) => a.at - b.at || a._i - b._i);
  const center = createNotificationCenter({ ...options, clock: () => { throw new Error('replay 不得读取时钟'); } });
  center.requestPermission(true, ordered.length ? ordered[0].at : 0);
  for (const e of ordered) center.push(e, e.at);
  if (ordered.length) center.flush(ordered[ordered.length - 1].at);
  return center.displayed();
}
