// 响应式文案 store：语言变更只改一个状态，所有绑定了文案的节点在同一轮通知里重取、重渲染。
// 这是「切语言不重启也生效」的触发机制：单一 locale 状态 + 订阅集合 + 同步广播。
//
// 热切换开销（任务给的式子）：
//   T_switch = N_refs × t_render
// N_refs = 当前引用文案的绑定数（订阅者数），t_render = 单次取词+插值+重渲染耗时。

import { performance } from 'node:perf_hooks';
import { translate, resolveLocale } from './i18n.mjs';

// 简单占位插值：{name}；缺失变量保留原占位，保证纯函数、可重复
export function renderVars(text, vars) {
  if (vars === undefined || vars === null) return String(text);
  return String(text).replace(/\{(\w+)\}/g, (match, key) => {
    const v = vars[key];
    return v === undefined || v === null ? match : String(v);
  });
}

export function createI18nStore({ bundles = {}, locale = 'zh-CN', supported = null, fallback = 'en' } = {}) {
  const initial = supported
    ? resolveLocale(locale, supported)
    : (bundles[locale] ? locale : resolveLocale(locale, Object.keys(bundles)));
  let current = initial ?? String(locale);
  let revision = 0;
  const listeners = new Set();

  // 取词是纯函数：同一 (bundles, locale, key, vars) 永远得到同一字符串
  function t(key, vars) {
    return renderVars(translate(bundles, current, key, fallback), vars);
  }

  // 切换语言：解析 → 相同则 no-op → 改状态、加版本号 → 同步通知全部订阅绑定
  function setLocale(next) {
    const resolved = supported
      ? resolveLocale(next, supported)
      : (bundles[next] ? next : (resolveLocale(next, Object.keys(bundles)) ?? next));
    if (resolved === current) {
      return { changed: false, locale: current, revision, refs: listeners.size };
    }
    current = resolved;
    revision += 1;
    const event = { locale: current, revision };
    // 拷贝后遍历：回调里允许 unsubscribe，不会漏通知或迭代异常
    for (const fn of [...listeners]) fn(event);
    return { changed: true, locale: current, revision, refs: listeners.size };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  // 把一个文案引用绑到目标：
  //   target 为函数时按「渲染回调」调用 target(text)；
  //   target 为带 textContent 的节点（DOM 元素或测试假节点）时直接写 textContent。
  // 绑定时立即渲染一次，之后每次语言变更自动重渲染；detach() 解除引用。
  function bind(target, key, vars) {
    const render = () => {
      const text = t(key, vars);
      if (typeof target === 'function') target(text);
      else if (target != null && 'textContent' in target) target.textContent = text;
    };
    render();
    const unsubscribe = subscribe(render);
    return {
      render,
      detach: unsubscribe,
      get text() { return t(key, vars); },
    };
  }

  return {
    t,
    setLocale,
    subscribe,
    bind,
    getLocale: () => current,
    getRevision: () => revision,
    listenerCount: () => listeners.size,
  };
}

// ---- 开销模型（纯计算） ----

export function switchCost({ refs, perRenderMs }) {
  if (!Number.isFinite(refs) || refs < 0 || !Number.isInteger(refs)) {
    throw new Error('switchCost: refs 须为非负整数');
  }
  if (!Number.isFinite(perRenderMs) || perRenderMs < 0) {
    throw new Error('switchCost: perRenderMs 须为非负数字');
  }
  return refs * perRenderMs;
}

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function quantile(values, q) {
  const s = [...values].sort((a, b) => a - b);
  const rank = Math.min(s.length, Math.max(1, Math.ceil(q * s.length)));
  return s[rank - 1];
}

// 微基准：先预热再测单次数渲染，返回中位数/p95（毫秒）
export function measurePerRender(renderOne, { rounds = 300, warmup = 30 } = {}) {
  for (let i = 0; i < warmup; i += 1) renderOne(i);
  const samples = [];
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    renderOne(i);
    samples.push(performance.now() - t0);
  }
  return { medianMs: median(samples), p95Ms: quantile(samples, 0.95), minMs: Math.min(...samples) };
}

// 模拟一次完整切换：N 个引用各重渲染一次，返回实测耗时与公式预测
export function simulateHotSwitch({ refs, renderOne }) {
  if (!Number.isInteger(refs) || refs < 0) throw new Error('simulateHotSwitch: refs 须为非负整数');
  const t0 = performance.now();
  for (let i = 0; i < refs; i += 1) renderOne(i);
  const measuredMs = performance.now() - t0;
  const perRenderMs = refs > 0 ? measuredMs / refs : 0;
  return {
    refs,
    measuredMs,
    perRenderMs,
    formulaMs: switchCost({ refs, perRenderMs }),
  };
}

// ---- 取舍：热切换 vs 重启生效，按切换频率定 ----
// 成本口径统一为「毫秒当量」：
//   热切换 = 一次性改造所有取值点的工程成本 refactorSites*refactorUnitMs
//            + 周期内每次切换的重渲染成本 N*t_render
//   重启   = 周期内每次切换的重启等待 restartMs（外加用户以为没切成功的体验损失）
// 返回盈亏平衡切换次数：累计切换超过它，热切换更划算。
export function chooseUpdateStrategy({
  switchesPerDay,
  days = 30,
  refs = 120,
  perRenderMs = 0.0005,
  restartMs = 1200,
  refactorSites = 40,
  refactorUnitMs = 60000, // 改造一个取值点约 1 分钟工程时间（建模当量）
} = {}) {
  const totalSwitches = Math.round(switchesPerDay * days);
  const hotPerSwitchMs = switchCost({ refs, perRenderMs });
  const refactorCostMs = refactorSites * refactorUnitMs;
  const hotTotalMs = refactorCostMs + totalSwitches * hotPerSwitchMs;
  const restartTotalMs = totalSwitches * restartMs;
  const strategy = hotTotalMs <= restartTotalMs ? 'hot' : 'restart';
  const savingMs = Math.abs(restartTotalMs - hotTotalMs);
  const breakEvenSwitches = restartMs > hotPerSwitchMs
    ? refactorCostMs / (restartMs - hotPerSwitchMs)
    : 0;
  return {
    strategy,
    totalSwitches,
    hotPerSwitchMs,
    hotTotalMs,
    restartTotalMs,
    savingMs,
    breakEvenSwitches: Math.round(breakEvenSwitches),
    // 选重启时必须明确提示「重启后生效」，否则用户会以为切换失败
    restartNotice: strategy === 'restart' ? '语言已选择，重启应用后生效' : null,
    rationale: strategy === 'hot'
      ? `周期内 ${totalSwitches} 次切换的重启等待（${restartTotalMs}ms）已超过改造+重渲染成本（${hotTotalMs}ms），热切换体验更优`
      : `周期内仅 ${totalSwitches} 次切换，重启总成本（${restartTotalMs}ms）低于一次性改造（${refactorCostMs}ms）；切换时提示重启生效即可`,
  };
}
