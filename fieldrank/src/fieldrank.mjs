// 类型感知的候选排序：读输入框声明的类型，排序分 = 基础词频 × 类型系数
// 旧排序只看全局词频，金额这类长尾输入被压到第七页之后，退格大多是翻页翻出来的

// 框类型按数字倾向从弱到强，单调性沿这个序列检查
export const FIELD_ORDER = ['text', 'numeric', 'amount'];

// 读框类型：type/inputmode 本来就写在 HTML 里，不读就只能把所有框当普通文本框
export function readFieldType(attrs = {}) {
  const type = String(attrs.type ?? 'text').toLowerCase();
  const mode = String(attrs.inputmode ?? '').toLowerCase();
  if (mode === 'decimal' || (type === 'number' && /^0?\./.test(String(attrs.step ?? '')))) return 'amount';
  if (type === 'number' || mode === 'numeric' || type === 'tel') return 'numeric';
  if (type === 'email' || mode === 'email') return 'email';
  if (type === 'url' || mode === 'url') return 'url';
  if (type === 'search') return 'search';
  return 'text';
}

// 候选分类：系数挂在分类上，不挂在具体词条上
export function candidateClass(text) {
  const s = String(text ?? '');
  if (/^\d+(\.\d+)?$/.test(s)) return 'digit';
  if (/^[一-鿿]+$/.test(s)) return 'han';
  if (/^[a-z]+$/i.test(s)) return 'latin';
  return 'mixed';
}

// 档位由表单实际输入分布定出：某类候选在这类框里的实际占比，除以它在文本框里的占比
// 普通文本框归一为 1，保证新排序在文本框里与旧排序完全一致
export function buildCoeffs(stats) {
  const out = {};
  for (const [field, dist] of Object.entries(stats)) {
    out[field] = {};
    for (const [cls, share] of Object.entries(dist)) {
      if (field === 'text') {
        out[field][cls] = 1;
        continue;
      }
      const base = stats.text?.[cls];
      out[field][cls] = base > 0 ? share / base : 1;
    }
  }
  return out;
}

// 单调性：每一类候选的系数沿框类型序列只能朝一个方向走，不能先升后降或先降后升
// 文本框系数归一为 1，数字类应一路升、汉字类应一路降；金额框里数字排到汉字后面，
// 就是数字的偏好方向反了，约束已破
export function monotonic(coeffs, order = FIELD_ORDER) {
  const classes = [...new Set(order.flatMap((f) => Object.keys(coeffs[f] ?? {})))];
  const breaks = [];
  for (const cls of classes) {
    let dir = 0;
    let prev = null;
    for (const f of order) {
      const v = coeffs[f]?.[cls];
      if (v === undefined) continue;
      if (prev !== null) {
        const d = Math.sign(v - prev);
        if (d !== 0) {
          if (dir === 0) dir = d;
          else if (d !== dir) breaks.push({ field: f, class: cls, from: prev, to: v });
        }
      }
      prev = v;
    }
  }
  return { ok: breaks.length === 0, breaks };
}

// 排序：legacy 只用全局词频，typed 乘类型系数，灰度期两套要能并存对比
// 同分时保持入参顺序，不破坏词频排序既有的稳定结论
export function rank(candidates, field, { coeffs = {}, variant = 'typed' } = {}) {
  const table = variant === 'legacy' ? {} : (coeffs[field] ?? {});
  return candidates
    .map((c, i) => {
      const k = table[candidateClass(c.text)] ?? 1;
      return { text: c.text, freq: c.freq, score: c.freq * k, i };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ i, ...rest }) => rest);
}

// 端到端守卫：金额框第一屏里数字候选必须在汉字前面
// 这是故事里给的判据——出现数字排在汉字后面，不用看系数表就知道约束破了
export function digitAheadOfHan(ranked, { pageSize = 5 } = {}) {
  const screen = ranked.slice(0, pageSize);
  const digitAt = screen.findIndex((c) => candidateClass(c.text) === 'digit');
  const hanAt = screen.findIndex((c) => candidateClass(c.text) === 'han');
  if (digitAt === -1) return { ok: false, reason: 'digit-not-on-first-screen' };
  if (hanAt === -1 || digitAt < hanAt) return { ok: true };
  return { ok: false, reason: 'digit-behind-han', digitAt, hanAt };
}
