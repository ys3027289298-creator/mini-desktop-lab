
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseProtocolUrl, ownedBy, sanitizeParams, createRelay,
  safeDecode, pathSegments, matchRoute, tierOf, withinRoots,
  validateParams, handoffOrStart,
} from '../src/protocol.mjs';

test('解析 scheme 与 host', () => {
  const r = parseProtocolUrl('myapp://open/a');
  assert.equal(r.scheme, 'myapp');
  assert.equal(r.host, 'open');
  assert.equal(r.path, '/a');
});
test('解析参数并解码', () => {
  const r = parseProtocolUrl('myapp://open/x?id=1&n=%E5%BC%A0');
  assert.equal(r.params.n, '张');
});
test('非法 url 返回 null', () => {
  assert.equal(parseProtocolUrl('nope'), null);
});
test('只认自己的 scheme', () => {
  assert.equal(ownedBy('myapp://x', 'myapp'), true);
});
test('别的 scheme 不认', () => {
  assert.equal(ownedBy('other://x', 'myapp'), false);
});
test('scheme 大小写无关', () => {
  assert.equal(ownedBy('MyApp://x', 'myapp'), true);
});
test('参数白名单过滤', () => {
  const p = sanitizeParams({ id: '1', evil: 'rm' }, ['id']);
  assert.deepEqual(p, { id: '1' });
});
test('缺失参数不补', () => {
  assert.deepEqual(sanitizeParams({}, ['id']), {});
});

test('首个实例成为主实例', () => {
  assert.equal(createRelay().claim('a').ok, true);
});
test('第二实例转发给主实例', () => {
  const r = createRelay();
  r.claim('a');
  assert.equal(r.claim('b').forwardTo, 'a');
});
test('主实例可收链接', () => {
  const r = createRelay();
  r.claim('a');
  assert.equal(r.push('myapp://x').queued, 1);
});
test('无主实例拒收', () => {
  assert.equal(createRelay().push('x').reason, 'no_owner');
});
test('drain 清空队列', () => {
  const r = createRelay();
  r.claim('a'); r.push('x');
  r.drain();
  assert.deepEqual(r.drain(), []);
});

// ---- 问题一：路径不能只看 host，要按路径分段匹配 ----
test('分段取到路径里的文档 id', () => {
  const segs = pathSegments('myapp://open/doc/42');
  assert.deepEqual(segs, ['doc', '42']);
});
test('无路径时为空段数组', () => {
  assert.deepEqual(pathSegments('myapp://open'), []);
});
test('分段路由命中文档页而不是首页', () => {
  const routes = [
    { id: 'home', segments: [], action: 'home' },
    { id: 'doc', host: 'open', segments: ['doc', ':id'], action: 'open-doc' },
  ];
  const r = matchRoute(routes, 'myapp://open/doc/42');
  assert.equal(r.action, 'open-doc');
  assert.equal(r.vars.id, '42');
});
test('根路径回落到首页路由', () => {
  const routes = [
    { id: 'home', segments: [], action: 'home' },
    { id: 'doc', segments: ['doc', ':id'], action: 'open-doc' },
  ];
  assert.equal(matchRoute(routes, 'myapp://open').action, 'home');
});
test('路由按具体度排序，注册顺序不影响结果', () => {
  const routes = [
    { id: 'doc', segments: ['doc', ':id'], action: 'open-doc' },
    { id: 'home', segments: [], action: 'home' },
  ];
  assert.equal(matchRoute(routes, 'myapp://open/doc/7').action, 'open-doc');
});
test('无匹配路由返回 null', () => {
  assert.equal(matchRoute([{ segments: ['x'] }], 'myapp://open/y'), null);
});
test('同一条链接路由两次结果一致（幂等）', () => {
  const routes = [{ id: 'doc', segments: ['doc', ':id'], action: 'open-doc' }];
  const url = 'myapp://open/doc/42';
  assert.deepEqual(matchRoute(routes, url), matchRoute(routes, url));
});

// ---- 问题二：百分号编码必须先解码，中文和空格都要还原 ----
test('中文与空格解码后才能按文件名查询', () => {
  const r = parseProtocolUrl('myapp://open/doc/1?name=%E6%8A%A5%E5%91%8A%20v1');
  assert.equal(r.params.name, '报告 v1');
});
test('畸形百分号编码不抛异常，保留原值并上报', () => {
  const r = parseProtocolUrl('myapp://open?name=%E4%A6');
  assert.equal(r.params.name, '%E4%A6');
  assert.deepEqual(r.decodeErrors, ['name']);
});
test('safeDecode 正常编码返回 ok', () => {
  assert.deepEqual(safeDecode('%E5%BC%A0'), { value: '张', ok: true });
});
test('safeDecode 畸形编码保留原值', () => {
  assert.equal(safeDecode('%zz').ok, false);
  assert.equal(safeDecode('%zz').value, '%zz');
});
test('同一条链接重复解析结果完全相同（幂等）', () => {
  const url = 'myapp://open/doc/1?name=%E6%8A%A5%E5%91%8A%20v1&id=3';
  assert.deepEqual(parseProtocolUrl(url), parseProtocolUrl(url));
});

// ---- 问题三：白名单分级、格式校验、目录约束、比值日志 ----
test('影响文件访问的参数归入 file 级', () => {
  assert.equal(tierOf({ affectsFile: true }), 'file');
});
test('影响网络访问的参数归入 network 级', () => {
  assert.equal(tierOf({ affectsNetwork: true }), 'network');
});
test('不触达文件与网络的参数归入 plain 级', () => {
  assert.equal(tierOf({}), 'plain');
});
test('允许目录内的相对路径解析通过', () => {
  assert.equal(withinRoots('a/b.txt', ['/data']), '/data/a/b.txt');
});
test('.. 穿越被目录约束拒绝', () => {
  assert.equal(withinRoots('../etc/passwd', ['/data']), null);
});
test('根外绝对路径被拒绝', () => {
  assert.equal(withinRoots('/etc/passwd', ['/data']), null);
});
test('多允许目录任一命中即可', () => {
  assert.equal(withinRoots('/tmp2/x', ['/data', '/tmp2']), '/tmp2/x');
});

const spec = {
  id: { tier: 'plain', pattern: /^\d{1,18}$/ },
  name: { tier: 'plain', pattern: /^[\p{L}\p{N} ._-]{1,128}$/u },
  file: { tier: 'file', roots: ['/data/docs'] },
  callback: { tier: 'network', allowedHosts: ['docs.example.com'] },
};

test('合法参数全部接受，比值为 1', () => {
  const r = validateParams({ id: '42', name: '报告 v1' }, spec);
  assert.deepEqual(r.params, { id: '42', name: '报告 v1' });
  assert.equal(r.ratio, 1);
  assert.deepEqual(r.dropped, []);
});
test('非白名单键被丢弃且比值小于一', () => {
  const r = validateParams({ id: '42', evil: 'rm -rf' }, spec);
  assert.deepEqual(r.params, { id: '42' });
  assert.equal(r.ratio, 0.5);
  assert.equal(r.dropped[0].reason, 'not_whitelisted');
});
test('丢弃参数时必须记日志，不能静默忽略', () => {
  const warns = [];
  validateParams({ id: '42', evil: 'x' }, spec, { logger: { warn: (m, x) => warns.push({ m, x }) } });
  assert.equal(warns.length, 1);
  assert.equal(warns[0].m, 'protocol_params_dropped');
  assert.equal(warns[0].x.dropped[0].key, 'evil');
});
test('格式不合法被拒', () => {
  const r = validateParams({ id: '1;DROP TABLE' }, spec);
  assert.equal(r.dropped[0].reason, 'bad_format');
  assert.equal(r.ratio, 0);
});
test('路径参数落在允许目录外被拒', () => {
  const r = validateParams({ file: '/etc/passwd' }, spec);
  assert.equal(r.dropped[0].reason, 'outside_allowed_dir');
});
test('路径参数在允许目录内被改写为解析后的完整路径', () => {
  const r = validateParams({ file: 'report/q.pdf' }, spec);
  assert.equal(r.params.file, '/data/docs/report/q.pdf');
});
test('网络参数主机不在允许列表被拒', () => {
  const r = validateParams({ callback: 'https://evil.example.com/x' }, spec);
  assert.equal(r.dropped[0].reason, 'host_not_allowed');
});
test('网络参数主机允许时通过', () => {
  const r = validateParams({ callback: 'https://docs.example.com/hook' }, spec);
  assert.equal(r.params.callback, 'https://docs.example.com/hook');
});
test('无参数时比值按 1 处理且不记日志', () => {
  const warns = [];
  const r = validateParams({}, spec, { logger: { warn: () => warns.push(1) } });
  assert.equal(r.ratio, 1);
  assert.equal(warns.length, 0);
});

// ---- 单实例转交：已在运行就转交，不能开第二个窗口 ----
test('首个实例自行处理链接', () => {
  const r = handoffOrStart(createRelay(), 'a', 'myapp://open/doc/1');
  assert.equal(r.mode, 'primary');
});
test('后续实例把链接转交给主实例', () => {
  const relay = createRelay();
  handoffOrStart(relay, 'a', 'myapp://x');
  const r = handoffOrStart(relay, 'b', 'myapp://open/doc/1');
  assert.equal(r.mode, 'handoff');
  assert.equal(r.forwardTo, 'a');
  assert.equal(relay.drain()[0], 'myapp://open/doc/1');
});
test('重复转交同一链接只处理一次', () => {
  const relay = createRelay();
  relay.claim('a');
  relay.push('myapp://open/doc/1');
  relay.push('myapp://open/doc/1');
  assert.deepEqual(relay.drainUnique(), ['myapp://open/doc/1']);
});
test('不同链接保留且顺序稳定', () => {
  const relay = createRelay();
  relay.claim('a');
  relay.push('myapp://open/doc/1');
  relay.push('myapp://open/doc/2');
  assert.deepEqual(relay.drainUnique(), ['myapp://open/doc/1', 'myapp://open/doc/2']);
});
