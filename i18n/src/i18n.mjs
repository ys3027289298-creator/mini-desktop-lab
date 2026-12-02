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

// ============================================================================
// 1) 本地化格式：日期与数字必须跟着语言走
//    反例：英文界面里日期仍渲染成「2026年12月2日」，看着像半成品。
// ============================================================================

// 我们的 locale 标识 → Intl BCP-47 标签（zh-CN 在 Intl 里本来就合法，这里统一收口）
const BCP47_TAGS = {
  'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', zh: 'zh-CN',
  en: 'en-US', 'en-US': 'en-US', 'en-GB': 'en-GB',
  de: 'de-DE', 'de-DE': 'de-DE',
  fr: 'fr-FR', 'fr-FR': 'fr-FR',
  ru: 'ru-RU', 'ru-RU': 'ru-RU',
  ja: 'ja-JP', 'ja-JP': 'ja-JP',
  ar: 'ar-SA', 'ar-SA': 'ar-SA',
  he: 'he-IL', fa: 'fa-IR', ur: 'ur-PK',
};
export function localeIntlTag(locale) {
  const s = String(locale ?? '');
  if (BCP47_TAGS[s]) return BCP47_TAGS[s];
  const base = s.split('-')[0].toLowerCase();
  return BCP47_TAGS[base] ?? (s || 'en-US');
}

// 日期：锚点 2026-12-02 在 zh-CN 长格式下正是「2026年12月2日」
export function formatDate(value, locale, options = {}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`formatDate: 无效日期 ${String(value)}`);
  const opts = { year: 'numeric', month: 'long', day: 'numeric', ...options };
  return new Intl.DateTimeFormat(localeIntlTag(locale), opts).format(date);
}

export function formatNumber(value, locale, options = {}) {
  return new Intl.NumberFormat(localeIntlTag(locale), options).format(value);
}

export function formatPercent(value, locale, options = {}) {
  return formatNumber(value, locale, { style: 'percent', ...options });
}

// 半成品检测：非中文界面里混进「年/月/日」标记，说明日期没走本地化
const CJK_DATE_MARKER = /[年月日]/;
export function localeConsistencyIssues(text, locale) {
  const base = String(locale ?? '').split('-')[0].toLowerCase();
  const issues = [];
  if (base !== 'zh' && CJK_DATE_MARKER.test(String(text ?? ''))) {
    issues.push({ kind: 'cjk-date-marker', text: String(text) });
  }
  return issues;
}

// ============================================================================
// 2) 布局适配：英文比中文长约 30%，按中文宽度写死的按钮会截断
// ============================================================================

// 以中文源文案宽度为基准 1.00 的膨胀系数（本产品 UI 短句的约定/实测值）。
// 与上面 widthBudget 的旧系数表语义不同：那张表保留给最初的自检，
// 这里是事故复盘后按「中文设计稿 → 各语言」重新标定的规则，en = 1.30 是锚点。
export const EXPANSION_VS_ZH = {
  zh: 1.0, 'zh-CN': 1.0, 'zh-TW': 1.05,
  en: 1.3, 'en-US': 1.3, 'en-GB': 1.3,
  de: 1.35, fr: 1.32, ru: 1.28, ja: 0.95, ar: 1.12,
};
export function expansionFactor(locale) {
  const s = String(locale ?? '');
  if (EXPANSION_VS_ZH[s] !== undefined) return EXPANSION_VS_ZH[s];
  const base = s.split('-')[0].toLowerCase();
  return EXPANSION_VS_ZH[base] ?? 1; // 未知语言不放大，和 widthBudget 的兜底一致
}

// 中文设计宽度 → 目标语言的按钮宽度预算
export function adaptButtonWidth(zhWidth, locale) {
  if (!Number.isFinite(zhWidth) || zhWidth < 0) {
    throw new Error('adaptButtonWidth: 中文宽度须为非负数字');
  }
  return Math.round(zhWidth * expansionFactor(locale));
}

function isWideCodePoint(code) {
  // CJK 统一表意、假名、谚文、全角标点/字符：约 1em 宽
  return (
    (code >= 0x1100 && code <= 0x115f) || // 谚文 Jamo
    (code >= 0x2e80 && code <= 0x303f) || // CJK 部首 + 标点
    (code >= 0x3040 && code <= 0x30ff) || // 假名
    (code >= 0x3400 && code <= 0x4dbf) || // 扩展 A
    (code >= 0x4e00 && code <= 0x9fff) || // 基本汉字
    (code >= 0xac00 && code <= 0xd7a3) || // 谚文音节
    (code >= 0xf900 && code <= 0xfaff) || // 兼容汉字
    (code >= 0xff00 && code <= 0xffef) // 全角形式
  );
}

// 近似字宽模型（em）：宽字符 1.0，拉丁/数字平均 0.55，空格 0.28。
// 没有 DOM/Canvas 的自检环境里用它做可复现的宽度估算；真实布局以浏览器 shaping 为准。
export function textWidthEm(text) {
  let width = 0;
  for (const ch of String(text ?? '')) {
    const code = ch.codePointAt(0);
    if (ch === ' ') width += 0.28;
    else if (isWideCodePoint(code)) width += 1;
    else width += 0.55;
  }
  return width;
}

export function textWidthPx(text, fontSize = 14) {
  return textWidthEm(text) * fontSize;
}

// 两组等长对照文案的平均宽度比（target/source），用来实测膨胀系数
export function meanWidthRatio(sourceTexts, targetTexts) {
  if (!Array.isArray(sourceTexts) || !Array.isArray(targetTexts)) {
    throw new Error('meanWidthRatio: 需要两个数组');
  }
  const n = Math.min(sourceTexts.length, targetTexts.length);
  if (n === 0) throw new Error('meanWidthRatio: 没有可对照的文案');
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const sw = textWidthEm(sourceTexts[i]);
    const tw = textWidthEm(targetTexts[i]);
    if (sw <= 0) throw new Error(`meanWidthRatio: 源文案宽度为 0：${JSON.stringify(sourceTexts[i])}`);
    sum += tw / sw;
  }
  return sum / n;
}

// RTL 镜像：物理属性翻转 + flex 方向反转 + 文本对齐改到右侧
const MIRRORED_PROPS = {
  left: 'right',
  right: 'left',
  marginLeft: 'marginRight',
  marginRight: 'marginLeft',
  paddingLeft: 'paddingRight',
  paddingRight: 'paddingLeft',
  borderLeft: 'borderRight',
  borderRight: 'borderLeft',
  borderTopLeftRadius: 'borderTopRightRadius',
  borderTopRightRadius: 'borderTopLeftRadius',
  borderBottomLeftRadius: 'borderBottomRightRadius',
  borderBottomRightRadius: 'borderBottomLeftRadius',
  left_: 'right_',
};
export function mirrorStyle(style, locale) {
  const out = { ...(style ?? {}) };
  if (!isRTL(locale)) return out;
  for (const [key, value] of Object.entries(out)) {
    if (key === 'textAlign') {
      if (value === 'left' || value === 'start') out[key] = 'right';
      else if (value === 'right' || value === 'end') out[key] = 'left';
    } else if (key === 'flexDirection') {
      if (value === 'row') out[key] = 'row-reverse';
      else if (value === 'row-reverse') out[key] = 'row';
    } else if (MIRRORED_PROPS[key]) {
      out[MIRRORED_PROPS[key]] = value;
      delete out[key];
    }
  }
  return out;
}

// 方向性图标集合：前进/后退/箭头/缩进这类带方向语义的图标，RTL 下要水平翻转；
// 设置齿轮、搜索、星标、关闭 X 等中性图标不翻（翻了反而错）。
export const DIRECTIONAL_ICONS = new Set([
  'back', 'forward', 'next', 'prev', 'previous',
  'chevron-left', 'chevron-right', 'caret-left', 'caret-right',
  'arrow-left', 'arrow-right', 'arrow-back', 'arrow-forward',
  'reply', 'send', 'indent', 'outdent',
  'align-left', 'align-right', 'expand-left', 'expand-right',
  'tab-prev', 'tab-next', 'list-prev', 'list-next',
]);
const DIRECTIONAL_NAME_RE = /(left|right|back|forward|prev|next|←|→|◀|▶|‹|›)/i;
export function iconFlip(icon, locale) {
  const name = String(icon ?? '').trim().toLowerCase();
  const directional = DIRECTIONAL_ICONS.has(name) || DIRECTIONAL_NAME_RE.test(name);
  const flip = isRTL(locale) && directional;
  return { icon: name, directional, flip, transform: flip ? 'scaleX(-1)' : 'none' };
}

export function directionForLocale(locale) {
  return isRTL(locale) ? 'rtl' : 'ltr';
}

// 按钮布局审计：
//  rule = 'fixed-zh' 旧规则——宽度按中文文案写死，英文变长即截断；
//  rule = 'adaptive' 新规则——min-width 取中文宽度×膨胀系数，宽度随内容增长，
//         超过 maxWidth 才换行（按钮不允许省略号截断文案）。
// items: [{ id, zh, text }]，text 是当前语言译文。
export function auditButtons(items, locale, {
  rule = 'adaptive',
  fontSize = 14,
  paddingX = 12,
  minWidth = 56,
  maxWidth = 260,
} = {}) {
  if (!Array.isArray(items)) throw new Error('auditButtons: items 须为数组');
  return items.map((item) => {
    const textPx = textWidthPx(item.text, fontSize);
    const zhPx = textWidthPx(item.zh ?? item.text, fontSize);
    const zhDesignWidth = Math.max(minWidth, Math.ceil(zhPx + paddingX * 2));
    let width;
    if (rule === 'fixed-zh') {
      width = zhDesignWidth;
    } else {
      const natural = Math.ceil(textPx + paddingX * 2);
      const budget = adaptButtonWidth(zhDesignWidth - paddingX * 2, locale) + paddingX * 2;
      width = Math.max(minWidth, Math.min(Math.max(natural, budget), maxWidth));
    }
    const contentBox = width - paddingX * 2;
    const truncated = textPx > contentBox + 0.5; // 单行 nowrap + overflow hidden 时会被裁
    return {
      id: item.id,
      width: Math.round(width),
      textPx: Math.round(textPx * 10) / 10,
      fits: !truncated,
      truncated,
    };
  });
}

export function summarizeAudit(rows) {
  const truncated = rows.filter((r) => r.truncated).length;
  return { total: rows.length, truncated, fit: rows.length - truncated, rows };
}

// 布局适配规则总表：扫描器/热切换之外的第三条结论，全部可由上面的函数验证
export function layoutRules(locale) {
  const rtl = isRTL(locale);
  return {
    locale: String(locale ?? ''),
    direction: rtl ? 'rtl' : 'ltr',
    expansion: expansionFactor(locale),
    // 1) 文本控件用 min-width 而非固定 width，预算 = 中文设计宽 × 膨胀系数
    widthRule: 'min-width: zhDesignWidth * expansionFactor(locale); width: fit-content;',
    // 2) 超长先增长、再换行，不用省略号吞按钮文案
    overflowRule: 'grow to content, wrap beyond max-width; ellipsis only for non-button labels',
    // 3) 对齐与镜像：逻辑属性 start/end，RTL 整体镜像
    alignment: rtl ? 'text-align: right; flex-direction: row-reverse; logical inline-start = right' : 'text-align: left; flex-direction: row; logical inline-start = left',
    mirror: mirrorStyle({ textAlign: 'left', flexDirection: 'row', marginLeft: 12, paddingLeft: 12 }, locale),
    // 4) 方向性图标随镜像翻转，中性图标不动
    iconRule: 'directional icons: transform: scaleX(-1) in RTL; neutral icons unchanged',
    iconTransform: iconFlip('arrow-left', locale),
  };
}
