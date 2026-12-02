
// 桌面端多语言：语言包回退、系统语言映射、RTL、文本扩展
export function resolveLocale(systemLocale, supported) {
  const s = String(systemLocale ?? '').replace('_', '-');
  if (supported.includes(s)) return s;
  const base = s.split('-')[0];
  const hit = supported.find((x) => x === base || x.startsWith(base + '-'));
  return hit ?? supported[0] ?? null;
}

// 文案回退：先精确匹配、再基语言、最后默认
export function translate(bundles, locale, key, fallback = 'en') {
  const chain = [locale, locale.split('-')[0], fallback];
  for (const l of chain) {
    if (bundles[l]?.[key] !== undefined) return bundles[l][key];
  }
  return key;
}

// 文本扩展：不同语言长度不同，德语平均长三成，布局要留余量
const EXPANSION = { de: 1.35, fr: 1.2, ru: 1.15, ja: 0.9, zh: 0.8 };
export function widthBudget(baseWidth, locale) {
  return Math.round(baseWidth * (EXPANSION[locale.split('-')[0]] ?? 1));
}

// RTL：从右到左的语言要翻转布局方向
export function isRTL(locale) {
  return ['ar', 'he', 'fa', 'ur'].includes(String(locale).split('-')[0].toLowerCase());
}
