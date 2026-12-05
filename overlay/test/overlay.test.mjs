
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topmost, hitTest, followScreen, shouldHide } from '../src/overlay.mjs';

test('置顶浮在最上面', () => {
  assert.equal(topmost({}).level, 'floating');
});
test('最小化时隐藏', () => {
  assert.equal(topmost({ minimized: true }).level, 'hidden');
});
test('不置顶时普通层级', () => {
  assert.equal(topmost({}, { onTop: false }).level, 'normal');
});
test('命中可见区域', () => {
  assert.equal(hitTest({ x: 10, y: 10 }, [{ x: 0, y: 0, width: 50, height: 50 }]).hit, true);
});
test('未命中则穿透', () => {
  assert.equal(hitTest({ x: 100, y: 100 }, [{ x: 0, y: 0, width: 50, height: 50 }]).passthrough, true);
});
test('不透明时不穿透', () => {
  assert.equal(hitTest({ x: 100, y: 100 }, [], { transparent: false }).passthrough, false);
});
test('跟随到所在屏', () => {
  const screens = [{ x: 0, y: 0, width: 1000, height: 800 }, { x: 1000, y: 0, width: 1000, height: 800 }];
  assert.equal(followScreen({ x: 1100, y: 100, width: 200, height: 100 }, screens).screen.x, 1000);
});
test('屏外坐标要报错', () => {
  assert.equal(followScreen({ x: -500, y: -500, width: 10, height: 10 }, [{ x: 0, y: 0, width: 100, height: 100 }]).reason, 'off_screen');
});
test('相对坐标换算', () => {
  const screens = [{ x: 0, y: 0, width: 1000, height: 800 }];
  assert.equal(followScreen({ x: 100, y: 100, width: 100, height: 100 }, screens).relative.x, 150);
});
test('别人全屏时要藏', () => {
  assert.equal(shouldHide({ otherAppFullscreen: true }).hide, true);
});
test('用户手动隐藏', () => {
  assert.equal(shouldHide({ userHidden: true }).reason, 'user');
});
test('正常显示', () => {
  assert.equal(shouldHide({}).hide, false);
});
