// 统一脱敏层：所有日志落点（内存环、轮转文件、关键级短日志、诊断包）
// 都必须经过这里。脱敏是写入前的唯一关口，不依赖每个调用点自觉。
//
// 反例（题述）：日志里直接打了请求体，用户密码/令牌就会明文落盘。
// 因此这里同时处理：
//   1) 自由文本里的路径 / 邮箱 / Bearer / JWT / 私钥块；
//   2) key=value、query string、JSON 键值里的敏感键；
//   3) 结构化 meta / 配置对象里按键名判定的敏感值（整值打码）。

export const REDACTED = '***REDACTED***';

// 敏感键归一化集合（去下划线/连字符/大小写），用于结构化对象按键名整值打码。
const SENSITIVE_KEYS = [
  'authorization', 'proxy-authorization', 'set-cookie', 'cookie',
  'client_secret', 'secret_key', 'secretkey', 'private_key', 'privatekey',
  'access_token', 'refresh_token', 'id_token', 'auth_token', 'csrf_token',
  'access_key', 'accesskey', 'api_key', 'apikey', 'api-key',
  'session_id', 'sessionid', 'password', 'passwd', 'pwd', 'passphrase',
  'secret', 'token', 'credential', 'credentials',
];

const SENSITIVE_KEY_SET = new Set(
  SENSITIVE_KEYS.map((k) => k.toLowerCase().replace(/[_-]/g, '')),
);

export function isSensitiveKey(key) {
  if (key === null || key === undefined) return false;
  const norm = String(key).toLowerCase().replace(/[_-\s]/g, '');
  return SENSITIVE_KEY_SET.has(norm)
    || /(password|passwd|pwd|secret|token|apikey|credential)/.test(norm);
}

// 带敏感键的键值对（长键在前）：键两侧可选引号 + : 或 = 分隔符 + 值。
// 值支持：双/单引号串、Authorization 式凭据方案、直到空白与分隔符的裸值。
// 覆盖 password=hunter2、password: hunter2、"password":"hunter2"、
// 'token': 'abc'、?access_token=tok&x=1、Authorization: Bearer xxx。
const KV_RE = /(["']?)(authorization|proxy-authorization|set-cookie|cookie|client_secret|secret_key|secretkey|private_key|privatekey|access_token|refresh_token|id_token|auth_token|csrf_token|access_key|accesskey|api_key|apikey|api-key|session_id|sessionid|password|passwd|pwd|passphrase|secret|token|credential|credentials)(["']?)(\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:Bearer|Basic|Token|Digest)\s+[^\s"',;}&\]\})]+|[^\s"',;}&\]\})]+)/gi;

const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z ]+)?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+)?PRIVATE KEY-----/g;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const BEARER_RE = /Bearer\s+[\w.-]+/gi;
const BASIC_RE = /Basic\s+[\w+/=._-]+/gi;
const WIN_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\\/]+/g;
const POSIX_HOME_RE = /\/home\/[^/]+/g;
const MAC_USER_PATH_RE = /\/Users\/[^/]+/g;
// 长度上界取 RFC 邮箱限制（local≤64、label≤63、domain≤253），
// 避免长单词无 @ 时贪婪回溯造成 O(n²)。
const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,253}(?:\.[A-Za-z0-9-]{1,63})+/g;

// 自由文本脱敏：纯函数，同样输入同样输出（重放确定性依赖它）。
export function redact(text) {
  let out = String(text ?? '');
  // 1) 整块私钥先抹掉
  out = out.replace(PRIVATE_KEY_RE, '***PRIVATE KEY REDACTED***');
  // 2) 带敏感键的键值对（含 Authorization: Bearer ... 整段），保留键与分隔符
  out = out.replace(KV_RE, (_match, q1, key, q2, sep) => `${q1}${key}${q2}${sep}${REDACTED}`);
  // 3) 没有敏感键上下文的凭据方案
  out = out.replace(BEARER_RE, 'Bearer ***');
  out = out.replace(BASIC_RE, 'Basic ***');
  // 4) JWT 形态的令牌
  out = out.replace(JWT_RE, '***JWT***');
  // 5) 路径里的用户名
  out = out.replace(WIN_USER_PATH_RE, 'C:\\Users\\***');
  out = out.replace(POSIX_HOME_RE, '/home/***');
  out = out.replace(MAC_USER_PATH_RE, '/Users/***');
  // 6) 邮箱
  out = out.replace(EMAIL_RE, '***@***');
  return out;
}

// 结构化值脱敏：对象按键名整值打码，字符串走 redact，数组递归。
export function redactValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redact(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSensitiveKey(k) ? REDACTED : redactValue(v);
    }
    return out;
  }
  return String(value);
}

// 配置脱敏入口（诊断包里的 config.redacted.json）。
export const redactConfig = redactValue;
