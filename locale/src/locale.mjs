
// 区域设置：数字与日期格式、时区、货币、排序
export function number(value, locale, { decimals = 0 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

// 日期：按区域给格式，但要保证可解析回来
export function date(d, locale, { withTime = false } = {}) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  return withTime
    ? d.toLocaleString(locale, { timeZone: 'UTC', hour12: false })
    : d.toLocaleDateString(locale, { timeZone: 'UTC' });
}

// 货币：小数位由币种决定，不能统一两位
export function currency(amount, currencyCode, locale) {
  const digits = { JPY: 0, KRW: 0, USD: 2, EUR: 2, CNY: 2 }[currencyCode] ?? 2;
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString(locale, { style: 'currency', currency: currencyCode, minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// 排序：按区域规则比较，不能直接用码点序
export function compare(a, b, locale) {
  return String(a).localeCompare(String(b), locale);
}

// 时区偏移：展示要带偏移，不能只给本地时间
export function offset(iso, timeZone) {
  try {
    const d = new Date(iso);
    const s = d.toLocaleString('en-US', { timeZone, timeZoneName: 'shortOffset' });
    return s.split(' ').pop() ?? null;
  } catch { return null; }
}
