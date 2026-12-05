
// 本地日志：级别过滤、轮转、脱敏、崩溃前的落盘
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger({ level = 'info', maxEntries = 100 } = {}) {
  const entries = [];
  return {
    log(lv, msg, meta) {
      if (LEVELS[lv] === undefined) return null;
      if (LEVELS[lv] < LEVELS[level]) return null;
      const e = { lv, msg, meta: meta ?? null, at: entries.length };
      entries.push(e);
      // 轮转：超上限丢最旧的，避免长时间运行吃满内存
      if (entries.length > maxEntries) entries.shift();
      return e;
    },
    debug(m, x) { return this.log('debug', m, x); },
    info(m, x) { return this.log('info', m, x); },
    warn(m, x) { return this.log('warn', m, x); },
    error(m, x) { return this.log('error', m, x); },
    entries() { return [...entries]; },
    count(lv) { return entries.filter((e) => e.lv === lv).length; },
  };
}

// 脱敏：路径里的用户名、令牌、邮箱都要打码
export function redact(text) {
  return String(text ?? '')
    .replace(/[A-Za-z]:\\Users\\[^\\]+/g, 'C:\\Users\\***')
    .replace(/\/home\/[^/]+/g, '/home/***')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '***@***')
    .replace(/Bearer\s+[\w.-]+/gi, 'Bearer ***');
}

// 崩溃前落盘：只写最后 N 条，且要同步写完
export function snapshot(entries, n = 20) {
  return entries.slice(-n).map((e) => `${e.lv}\t${e.msg}\t${JSON.stringify(e.meta)}`).join('\n');
}
