
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, dedupeByUrl, sort, flatten } from '../src/bookmark.mjs';

test('顶层添加', () => {
  assert.equal(add([], { id: 1, title: 'a' }).tree.length, 1);
});
test('重复 id 被拒', () => {
  assert.equal(add([{ id: 1 }], { id: 1 }).reason, 'exists');
});
test('加到子层级', () => {
  const r = add([{ id: 'f', title: 'F', children: [] }], { id: 2, title: 'b' }, 'f');
  assert.equal(r.tree[0].children.length, 1);
});
test('按网址去重', () => {
  const r = dedupeByUrl([{ id: 1, url: 'u' }, { id: 2, url: 'u' }]);
  assert.equal(r.length, 1);
});
test('不同网址保留', () => {
  const r = dedupeByUrl([{ id: 1, url: 'u' }, { id: 2, url: 'v' }]);
  assert.equal(r.length, 2);
});
test('文件夹排在书签前', () => {
  const r = sort([{ title: 'b', url: 'u' }, { title: 'a' }]);
  assert.equal(r[0].title, 'a');
});
test('同类按名称排序', () => {
  const r = sort([{ title: 'b', url: 'u' }, { title: 'a', url: 'v' }]);
  assert.equal(r[0].title, 'a');
});
test('扁平化带路径', () => {
  const r = flatten([{ title: 'F', children: [{ title: 'x', url: 'u' }] }]);
  assert.equal(r[0].path, 'F/x');
});
test('扁平化只出书签', () => {
  assert.equal(flatten([{ title: 'F', children: [] }]).length, 0);
});
