
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutostart } from '../src/autostart.mjs';

test('注册成功', () => {
  assert.equal(createAutostart().register('app', '/bin/app').ok, true);
});
test('缺命令被拒', () => {
  assert.equal(createAutostart().register('app', '').reason, 'no_cmd');
});
test('否决后不再注册', () => {
  const a = createAutostart();
  a.decline('app');
  assert.equal(a.register('app', '/bin/app').reason, 'declined');
});
test('否决状态可查', () => {
  const a = createAutostart();
  a.decline('app');
  assert.equal(a.isDeclined('app'), true);
});
test('注销后清单为空', () => {
  const a = createAutostart();
  a.register('app', '/bin/app');
  a.unregister('app');
  assert.equal(a.effective().length, 0);
});
test('禁用后不在生效清单', () => {
  const a = createAutostart();
  a.register('app', '/bin/app');
  a.setEnabled('app', false);
  assert.equal(a.effective().length, 0);
});
test('重新启用恢复', () => {
  const a = createAutostart();
  a.register('app', '/bin/app');
  a.setEnabled('app', false);
  a.setEnabled('app', true);
  assert.equal(a.effective().length, 1);
});
test('对不存在的项设禁用报错', () => {
  assert.equal(createAutostart().setEnabled('x', true).reason, 'not_found');
});
test('linux 系统级需提权', () => {
  assert.equal(createAutostart().needsElevation('system:app', 'linux'), true);
});
test('linux 用户级不需提权', () => {
  assert.equal(createAutostart().needsElevation('user:app', 'linux'), false);
});
test('未知平台不需提权', () => {
  assert.equal(createAutostart().needsElevation('any', 'darwin'), false);
});
