import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactValue, redactConfig, isSensitiveKey, REDACTED } from '../src/redact.mjs';

// 原有 5 条脱敏断言（logging.test.mjs 也覆盖）在新关口上继续成立
test('Windows 用户名被打码', () => {
  assert.ok(!redact('C:\\Users\\alice\\a.txt').includes('alice'));
  assert.equal(redact('C:\\Users\\alice\\a.txt'), 'C:\\Users\\***\\a.txt');
});
test('Linux 家目录被打码', () => {
  assert.ok(!redact('/home/bob/x').includes('bob'));
  assert.equal(redact('/home/bob/x'), '/home/***/x');
});
test('macOS 用户目录被打码', () => {
  assert.ok(!redact('/Users/carol/Library/Logs/app.log').includes('carol'));
});
test('邮箱被打码', () => {
  assert.equal(redact('a@b.com'), '***@***');
});
test('Bearer 令牌被打码', () => {
  assert.ok(!redact('Bearer abc.def').includes('abc.def'));
  assert.equal(redact('Bearer abc.def'), 'Bearer ***');
});
test('普通文本不变', () => {
  assert.equal(redact('hello'), 'hello');
  assert.equal(redact('config theme=dark language=zh'), 'config theme=dark language=zh');
});

// —— 题述反例：请求体里的密码/令牌必须在写入前被统一脱敏 ——
test('请求体 JSON 中的 password 明文不落盘（文本层）', () => {
  const out = redact('POST /login body={"username":"alice","password":"hunter2"}');
  assert.ok(!out.includes('hunter2'));
  assert.ok(out.includes(REDACTED));
  assert.ok(out.includes('alice')); // 用户名不在脱敏范围
});

test('key=value 形式的 password/token/api_key 被打码', () => {
  assert.match(redact('login password=hunter2 ok'), /password=\*\*\*REDACTED\*\*\*/);
  assert.ok(!redact('token=tok_secret_123').includes('tok_secret_123'));
  assert.ok(!redact('api_key=AKIA1234567890').includes('AKIA1234567890'));
  assert.ok(!redact('?access_token=tok_xyz&x=1').includes('tok_xyz'));
  assert.ok(redact('?access_token=tok_xyz&x=1').includes(REDACTED));
});

test('Authorization 头整段（含 Bearer/JWT）被打码', () => {
  const out = redact('Authorization: Bearer eyJabc.def.ghi');
  assert.ok(!out.includes('eyJabc.def.ghi'));
  assert.ok(!out.includes('Bearer')); // 键值规则把方案+凭据一起抹掉
});

test('私钥块整体打码', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAK\n-----END RSA PRIVATE KEY-----';
  const out = redact(pem);
  assert.ok(!out.includes('MIIEpAIBAAK'));
  assert.ok(out.includes('PRIVATE KEY REDACTED'));
});

test('脱敏幂等：对已脱敏文本再跑一次结果不变', () => {
  const once = redact('password=hunter2 and Bearer abc.def and a@b.com');
  assert.equal(redact(once), once);
});

test('非敏感的键名不误伤（tokenize 之类不含分隔符不匹配）', () => {
  assert.equal(redact('tokenize the stream with tokenizer v2'), 'tokenize the stream with tokenizer v2');
});

// —— 结构化 meta / 配置 ——
test('redactValue 按敏感键整值打码，普通字段保留', () => {
  const out = redactValue({
    theme: 'dark', language: 'zh-CN', window: { width: 1200 },
    password: 'p@ss', token: 't', apiKey: 'k',
    nested: { secret: 's', ok: 1 },
    arr: [{ password: 'x' }, 'plain'],
  });
  assert.deepEqual(out.theme, 'dark');
  assert.deepEqual(out.window, { width: 1200 });
  assert.equal(out.password, REDACTED);
  assert.equal(out.token, REDACTED);
  assert.equal(out.apiKey, REDACTED);
  assert.equal(out.nested.secret, REDACTED);
  assert.equal(out.nested.ok, 1);
  assert.equal(out.arr[0].password, REDACTED);
  assert.equal(out.arr[1], 'plain');
});

test('redactConfig 是 redactValue 的别名入口', () => {
  assert.equal(redactConfig({ db: { password: 'x' } }).db.password, REDACTED);
});

test('isSensitiveKey 覆盖归一化形态', () => {
  for (const k of ['password', 'Password', 'API_KEY', 'api-key', 'accessToken', 'client_secret', 'authorization', 'cookie']) {
    assert.ok(isSensitiveKey(k), `${k} 应判定为敏感键`);
  }
  assert.ok(!isSensitiveKey('theme'));
  assert.ok(!isSensitiveKey('width'));
});

test('null/undefined/数字/布尔安全透传', () => {
  assert.equal(redactValue(null), null);
  assert.equal(redactValue(undefined), undefined);
  assert.equal(redactValue(42), 42);
  assert.equal(redactValue(true), true);
});
