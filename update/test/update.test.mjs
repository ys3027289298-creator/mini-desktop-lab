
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

// ---- 灰度 ----
import { bucketOf, inRollout, createRollout, ROLLOUT_STAGES, activationDeadline, createDelivery, FEATURE_GRACE_MS } from '../src/update.mjs';

test('同一用户同一版本分桶稳定', () => {
  const a = bucketOf('user-42', { version: '2.0.0' });
  const b = bucketOf('user-42', { version: '2.0.0' });
  assert.equal(a, b);
});
test('重放两次落在同一组', () => {
  const run = () => ['u1', 'u2', 'u3', 'u4', 'u5'].map((u) => inRollout(u, { version: '2.0.0', percent: 5 }));
  assert.deepEqual(run(), run());
});
test('不同版本重新洗牌', () => {
  const users = Array.from({ length: 200 }, (_, i) => `u${i}`);
  const a = users.filter((u) => inRollout(u, { version: '2.0.0', percent: 5 }));
  const b = users.filter((u) => inRollout(u, { version: '2.0.1', percent: 5 }));
  assert.notDeepEqual(a, b);
});
test('首批比例是 5%', () => {
  assert.equal(ROLLOUT_STAGES[0], 5);
});
test('5% 覆盖人数约两成误差内', () => {
  const users = Array.from({ length: 20000 }, (_, i) => `u${i}`);
  const hit = users.filter((u) => inRollout(u, { version: '2.0.0', percent: 5 })).length;
  assert.ok(Math.abs(hit / users.length - 0.05) < 0.01, `hit=${hit}`);
});
test('100% 全部命中', () => {
  assert.equal(inRollout('anyone', { version: '2.0.0', percent: 100 }), true);
});
test('0% 无人命中', () => {
  assert.equal(inRollout('anyone', { version: '2.0.0', percent: 0 }), false);
});
test('非法桶数返回 null', () => {
  assert.equal(bucketOf('u', { buckets: 0 }), null);
});

test('灰度从首批开始', () => {
  assert.equal(createRollout({ version: '2.0.0' }).percent, 5);
});
test('放量逐档上升', () => {
  const r = createRollout({ version: '2.0.0' });
  assert.equal(r.advance(), 25);
  assert.equal(r.advance(), 50);
  assert.equal(r.advance(), 100);
});
test('到顶不再上升', () => {
  const r = createRollout({ version: '2.0.0' });
  r.advance(); r.advance(); r.advance();
  assert.equal(r.advance(), 100);
});
test('暂停后不再放量', () => {
  const r = createRollout({ version: '2.0.0' });
  assert.equal(r.pause(), true);
  assert.equal(r.advance(), null);
  assert.equal(r.percent, 5);
});
test('暂停后恢复', () => {
  const r = createRollout({ version: '2.0.0' });
  r.pause();
  assert.equal(r.resume(), true);
  assert.equal(r.advance(), 25);
});
test('撤回后无人收到', () => {
  const r = createRollout({ version: '2.0.0' });
  assert.equal(r.abort(), true);
  assert.equal(r.offers('u1'), false);
  assert.equal(r.percent, 0);
});
test('撤回后不能放量或恢复', () => {
  const r = createRollout({ version: '2.0.0' });
  r.abort();
  assert.equal(r.advance(), null);
  assert.equal(r.resume(), false);
});
test('缺版本拒绝创建', () => {
  assert.throws(() => createRollout({}), /version/);
});

// ---- 延迟生效 ----
test('普通更新期限两周', () => {
  assert.equal(FEATURE_GRACE_MS, 14 * 24 * 60 * 60 * 1000);
});
test('普通更新按安装时间加两周', () => {
  const t = new Date(2026, 0, 1, 10, 0, 0).getTime();
  assert.equal(activationDeadline(t, 'normal'), t + FEATURE_GRACE_MS);
});
test('安全更新当天到期', () => {
  const t = new Date(2026, 0, 1, 10, 0, 0).getTime();
  const d = new Date(activationDeadline(t, 'security'));
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 0);
  assert.equal(d.getDate(), 1);
  assert.equal(d.getHours(), 23);
  assert.equal(d.getMinutes(), 59);
});
test('非法安装时间返回 null', () => {
  assert.equal(activationDeadline(NaN), null);
});

test('安装后处于待生效', () => {
  const d = createDelivery({ version: '2.0.0' });
  assert.equal(d.install().ok, true);
  assert.equal(d.status(), 'pending');
});
test('下次启动切到新版本', () => {
  const d = createDelivery({ version: '2.0.0' });
  d.install();
  assert.deepEqual(d.launch(), { activated: true, version: '2.0.0' });
  assert.equal(d.status(), 'active');
});
test('生效前可撤回', () => {
  const d = createDelivery({ version: '2.0.0' });
  d.install();
  assert.deepEqual(d.revoke(), { revoked: true, version: '2.0.0' });
  assert.equal(d.status(), 'revoked');
});
test('生效后不能撤回', () => {
  const d = createDelivery({ version: '2.0.0' });
  d.install();
  d.launch();
  assert.equal(d.revoke().revoked, false);
});
test('撤回后不能再生效', () => {
  const d = createDelivery({ version: '2.0.0' });
  d.install();
  d.revoke();
  assert.equal(d.launch().activated, false);
});
test('未到期不强制', () => {
  let t = 1000000;
  const d = createDelivery({ version: '2.0.0', now: () => t });
  d.install();
  assert.equal(d.due(), false);
  assert.equal(d.force().forced, false);
});
test('普通更新到期强制生效', () => {
  let t = 1000000;
  const d = createDelivery({ version: '2.0.0', now: () => t });
  d.install();
  t += FEATURE_GRACE_MS;
  assert.equal(d.due(), true);
  assert.deepEqual(d.force(), { forced: true, version: '2.0.0', restart: true });
  assert.equal(d.status(), 'active');
});
test('安全更新当天强制生效', () => {
  const t = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const d = createDelivery({ version: '2.0.0', severity: 'security', now: () => t });
  d.install();
  assert.equal(d.due(new Date(2026, 0, 1, 22, 0, 0).getTime()), false);
  assert.equal(d.due(new Date(2026, 0, 1, 23, 59, 59, 999).getTime()), true);
});
test('自启用户走强制路径', () => {
  const d = createDelivery({ version: '2.0.0', autostart: true });
  d.install();
  assert.equal(d.info().strategy, 'forced');
});
test('非自启用户走延迟路径', () => {
  const d = createDelivery({ version: '2.0.0' });
  d.install();
  assert.equal(d.info().strategy, 'delayed');
});
test('自启用户到期仍能强制生效', () => {
  let t = 1000000;
  const d = createDelivery({ version: '2.0.0', autostart: true, now: () => t });
  d.install();
  t += FEATURE_GRACE_MS;
  assert.equal(d.force().forced, true);
});
test('撤回后不能再安装', () => {
  const d = createDelivery({ version: '2.0.0' });
  d.install();
  d.revoke();
  assert.equal(d.install().reason, 'revoked');
});
