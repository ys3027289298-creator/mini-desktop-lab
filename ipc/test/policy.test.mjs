
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPrefixPolicy,
  prefixOf,
  compilePolicy,
  createCompiledPolicy,
  blastRadius,
  choosePrefixDepth,
} from '../src/policy.mjs';

// 代表性目录树：根下 a、b 两个目录，a 下有子树，用于量化越权影响
const TREE = {
  '': ['a', 'b'],
  a: ['c', 'd'],
  'a/c': ['e', 'f'],
  b: ['g'],
};

test('方法未授权直接拒绝', () => {
  const p = createPrefixPolicy([{ method: 'fs:read', prefix: '/a/' }]);
  assert.equal(p.check('fs:exec', '/a/x').ok, false);
  assert.equal(p.check('fs:exec', '/a/x').reason, 'method_not_allowed');
});

test('前缀内放行、前缀外拒绝', () => {
  const p = createPrefixPolicy([{ method: 'fs:read', prefix: '/a/' }]);
  assert.equal(p.check('fs:read', '/a/c/e').ok, true);
  assert.equal(p.check('fs:read', '/b/g').ok, false);
});

test('前缀匹配不被同名兄弟目录绕过', () => {
  const p = createPrefixPolicy([{ method: 'fs:read', prefix: '/a/' }]);
  assert.equal(p.check('fs:read', '/a-evil/x').ok, false); // /a/ 不应命中 /a-evil
  assert.equal(p.check('fs:read', '/a').ok, true);           // 前缀目录本身命中
});

test('路径穿越一律拒绝', () => {
  const p = createPrefixPolicy([{ method: 'fs:read', prefix: '/a/' }]);
  assert.equal(p.check('fs:read', '/a/../etc/passwd').reason, 'bad_path');
  assert.equal(p.check('fs:read', '/a/..').reason, 'bad_path');
});

test('同方法多规则取并集', () => {
  const p = createPrefixPolicy([
    { method: 'fs:read', prefix: '/a/' },
    { method: 'fs:read', prefix: '/b/' },
  ]);
  assert.equal(p.check('fs:read', '/a/c').ok, true);
  assert.equal(p.check('fs:read', '/b/g').ok, true);
  assert.equal(p.check('fs:read', '/other').ok, false);
});

test('方法级规则（前缀 /）放行任意路径', () => {
  const p = createPrefixPolicy([{ method: 'app:quit', prefix: '/' }]);
  assert.equal(p.check('app:quit', '/anything').ok, true);
});

test('prefixOf 按层数截取', () => {
  assert.equal(prefixOf('/a/b/c/d', 2), '/a/b/');
  assert.equal(prefixOf('/a/b/c/d', 0), '/');
  assert.equal(prefixOf('/a/../b', 1), null);
});

test('blastRadius 统计前缀下可触达目标数', () => {
  assert.equal(blastRadius(TREE, '/'), 7);          // 全树 7 个节点
  assert.equal(blastRadius(TREE, '/a/'), 4);        // a 子树：c,d,e,f
  assert.equal(blastRadius(TREE, '/a/c/'), 2);      // e,f
  assert.equal(blastRadius(TREE, '/nonexistent/'), 0);
});

test('choosePrefixDepth 在安全线内选最浅前缀', () => {
  const candidates = [
    { prefix: '/', depth: 0 },
    { prefix: '/a/', depth: 1 },
    { prefix: '/a/c/', depth: 2 },
  ];
  // 上限 4：根(7) 超线，/a/(4) 达标，选 depth=1 而非更深的 2
  const r = choosePrefixDepth(TREE, candidates, 4);
  assert.equal(r.depth, 1);
  assert.equal(r.blast, 4);
});

test('所有前缀都超线时返回最深并标记不可行', () => {
  const candidates = [{ prefix: '/a/c/', depth: 2 }];
  const r = choosePrefixDepth(TREE, candidates, 1);
  assert.equal(r.feasible, false);
  assert.equal(r.depth, 2);
});

test('构建期注入：编译产物可重建出等价策略且被冻结', () => {
  const rules = [{ method: 'fs:read', prefix: '/a/' }];
  const src = compilePolicy(rules);
  const p = createCompiledPolicy(src);
  assert.equal(p.check('fs:read', '/a/x').ok, true);
  assert.equal(p.check('fs:read', '/b/x').ok, false);
  assert.ok(Object.isFrozen((0, eval)(src)));
});
