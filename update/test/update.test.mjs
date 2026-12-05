
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canUpdate, pickPatch, nextChunk, createUpdateState } from '../src/update.mjs';

test('新版本可更新', () => {
  assert.equal(canUpdate('1.0.0', '1.0.1'), true);
});
test('大版本可更新', () => {
  assert.equal(canUpdate('1.9.9', '2.0.0'), true);
});
test('同版本不更新', () => {
  assert.equal(canUpdate('1.0.0', '1.0.0'), false);
});
test('旧版本不降级', () => {
  assert.equal(canUpdate('2.0.0', '1.0.0'), false);
});
test('默认不装预发布', () => {
  assert.equal(canUpdate('1.0.0', '1.1.0-beta'), false);
});
test('允许时装预发布', () => {
  assert.equal(canUpdate('1.0.0', '1.1.0-beta', { allowPrerelease: true }), true);
});
test('非法版本不更新', () => {
  assert.equal(canUpdate('v1', '1.0.0'), false);
});

test('按基础版本选补丁', () => {
  const p = pickPatch('1.0.0', [{ from: '1.0.0', url: 'a' }, { from: '1.1.0', url: 'b' }]);
  assert.equal(p.url, 'a');
});
test('无匹配补丁返回 null', () => {
  assert.equal(pickPatch('9.9.9', [{ from: '1.0.0' }]), null);
});

test('下一块范围', () => {
  assert.deepEqual(nextChunk(0, 100, 30), { from: 0, to: 30 });
});
test('最后一块被截断', () => {
  assert.deepEqual(nextChunk(90, 100, 30), { from: 90, to: 100 });
});
test('下载完成返回 null', () => {
  assert.equal(nextChunk(100, 100, 30), null);
});
test('非法参数返回 null', () => {
  assert.equal(nextChunk(-1, 100, 30), null);
});

test('安装后可回滚', () => {
  const s = createUpdateState();
  s.install('1.0.0'); s.install('1.1.0');
  assert.equal(s.current, '1.1.0');
  assert.equal(s.rollback(), '1.0.0');
});
test('无历史回滚返回 null', () => {
  assert.equal(createUpdateState().rollback(), null);
});
test('回滚后不能再回滚', () => {
  const s = createUpdateState();
  s.install('a'); s.install('b');
  s.rollback();
  assert.equal(s.rollback(), null);
});
