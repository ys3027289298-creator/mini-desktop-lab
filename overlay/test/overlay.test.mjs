
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  topmost,
  hitTest,
  followScreen,
  shouldHide,
  createExceptionTable,
  defaultExceptionTable,
  exceptionCount,
  missingExceptionScreens,
  TRANSACTION_SCREENS,
  savePosition,
  restorePosition,
  contentBounds,
  coalesceMoves,
} from '../src/overlay.mjs';

// ---------------------------------------------------------------- 层级

test('置顶浮在最上面', () => {
  assert.equal(topmost({}).level, 'floating');
});
test('最小化时隐藏', () => {
  assert.equal(topmost({ minimized: true }).level, 'hidden');
});
test('不置顶时普通层级', () => {
  assert.equal(topmost({}, { onTop: false }).level, 'normal');
});
test('不置顶时不会遮挡', () => {
  assert.equal(topmost({}, { onTop: false }).occludes, false);
});
test('支付确认界面压住悬浮层', () => {
  const r = topmost({}, { screenKind: 'payment_confirm' });
  assert.equal(r.level, 'beneath');
  assert.equal(r.suppressedBy, 'payment_confirm');
  assert.equal(r.occludes, false);
});
test('密码输入界面压住悬浮层', () => {
  assert.equal(topmost({ screenKind: 'password_input' }).level, 'beneath');
});
test('电子签名界面压住悬浮层', () => {
  assert.equal(topmost({ screenKind: 'electronic_signature' }).level, 'beneath');
});
test('例外界面可以通过 state 传入', () => {
  assert.equal(topmost({ screen: 'payment_confirm' }).level, 'beneath');
});
test('普通界面不压制悬浮层', () => {
  assert.equal(topmost({ screenKind: 'chat' }).level, 'floating');
});
test('没有界面信息时保持浮层', () => {
  assert.equal(topmost({}).level, 'floating');
});
test('最小化优先于例外界面', () => {
  assert.equal(topmost({ minimized: true, screenKind: 'payment_confirm' }).reason, 'minimized');
});

test('例外名单默认包含三类交易界面', () => {
  const missing = missingExceptionScreens();
  assert.deepEqual(missing, []);
  assert.equal(exceptionCount(), TRANSACTION_SCREENS.length);
});
test('交易界面数量等于例外名单条数', () => {
  assert.equal(exceptionCount(), 3);
});
test('例外名册可按标签查询', () => {
  assert.equal(defaultExceptionTable.has('支付确认'), true);
});
test('例外名册忽略大小写', () => {
  assert.equal(defaultExceptionTable.has('Payment_Confirm'), true);
});
test('可以注入自定义数据库表', () => {
  const db = createExceptionTable([
    { kind: 'payment_confirm', label: '支付确认' },
    { kind: 'custom_confirm' },
  ]);
  assert.equal(db.has('custom_confirm'), true);
  assert.equal(db.count(), 2);
});
test('例外名册可增删', () => {
  const db = createExceptionTable(['payment_confirm']);
  db.add('password_input');
  db.remove('payment_confirm');
  assert.equal(db.has('password_input'), true);
  assert.equal(db.has('payment_confirm'), false);
});
test('内置名单缺项能被检出', () => {
  const db = createExceptionTable(['payment_confirm', 'password_input']);
  assert.deepEqual(missingExceptionScreens(db), ['electronic_signature']);
});
test('非例外界面即使在自定义表里也照常浮起', () => {
  const db = createExceptionTable(['payment_confirm']);
  assert.equal(topmost({ screenKind: 'password_input' }, { exceptions: db }).level, 'floating');
});

// ---------------------------------------------------------------- 位置记忆

const screen = { x: 0, y: 0, width: 1920, height: 1080 };

test('保存位置存的是比例', () => {
  const saved = savePosition({ x: 960, y: 540, width: 200, height: 100 }, screen);
  assert.ok(Math.abs(saved.rx - 960 / (1920 - 200)) < 1e-9);
  assert.ok(Math.abs(saved.ry - 540 / (1080 - 100)) < 1e-9);
});
test('比例按去掉窗口尺寸后的可移动范围算', () => {
  assert.ok(Math.abs(savePosition({ x: 860, y: 490, width: 200, height: 100 }, screen).rx - 0.5) < 1e-9);
});
test('记录屏幕宽高比', () => {
  const saved = savePosition({ x: 100, y: 100, width: 200, height: 100 }, screen);
  assert.ok(Math.abs(saved.aspect - 1920 / 1080) < 1e-9);
});
test('窗口比屏幕大时无法保存比例', () => {
  assert.equal(savePosition({ x: 0, y: 0, width: 2000, height: 1200 }, screen), null);
});
test('非数值坐标不保存', () => {
  assert.equal(savePosition({ x: NaN, y: 0, width: 100, height: 100 }, screen), null);
});

test('换分辨率后按比例还原', () => {
  const saved = savePosition({ x: 860, y: 490, width: 200, height: 100 }, screen);
  const small = { x: 0, y: 0, width: 1280, height: 720 };
  const r = restorePosition(saved, small);
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.x - 540) < 1);
  assert.ok(Math.abs(r.y - 310) < 1);
});
test('带屏幕偏移的还原', () => {
  const saved = savePosition({ x: 0, y: 0, width: 200, height: 100 }, screen);
  const second = { x: 1920, y: 0, width: 1920, height: 1080 };
  assert.equal(restorePosition(saved, second).x, 1920);
});
test('比例越界被夹回', () => {
  const r = restorePosition({ rx: 1.4, ry: -0.2, aspect: 16 / 9, width: 200, height: 100 }, screen);
  assert.ok(r.rx <= 1 && r.ry >= 0);
});
test('比例边界可达屏幕右下角', () => {
  const saved = savePosition({ x: 1720, y: 980, width: 200, height: 100 }, screen);
  assert.equal(saved.rx, 1);
  assert.equal(saved.ry, 1);
  assert.equal(restorePosition(saved, screen).x, 1720);
});

test('宽高比差太多时要求手动重摆', () => {
  const saved = savePosition({ x: 960, y: 540, width: 200, height: 100 }, screen);
  const portrait = { x: 0, y: 0, width: 1080, height: 1920 };
  const r = restorePosition(saved, portrait);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'aspect_mismatch');
  assert.equal(r.needsManualPlacement, true);
});
test('宽高比在容差内可自动还原', () => {
  const saved = savePosition({ x: 960, y: 540, width: 200, height: 100 }, screen);
  const near = { x: 0, y: 0, width: 1600, height: 900 };
  assert.equal(restorePosition(saved, near).ok, true);
});
test('容差可配置', () => {
  const saved = savePosition({ x: 960, y: 540, width: 200, height: 100 }, screen);
  const near = { x: 0, y: 0, width: 1600, height: 1000 };
  assert.equal(restorePosition(saved, near, null, { maxAspectDrift: 0.01 }).ok, false);
});
test('无记录要求手动摆放', () => {
  assert.equal(restorePosition(null, screen).needsManualPlacement, true);
});
test('窗口比新屏幕大时要求手动摆放', () => {
  const saved = { rx: 0.5, ry: 0.5, aspect: 16 / 9, width: 2000, height: 100 };
  assert.equal(restorePosition(saved, screen).reason, 'window_too_large');
});
test('指定新尺寸后仍按比例还原', () => {
  const saved = savePosition({ x: 860, y: 490, width: 200, height: 100 }, screen);
  const r = restorePosition(saved, screen, { width: 400, height: 300 });
  assert.ok(Math.abs(r.x - 760) < 1);
});

// ---------------------------------------------------------------- 点击穿透

test('命中可见区域', () => {
  assert.equal(hitTest({ x: 10, y: 10 }, [{ x: 0, y: 0, width: 50, height: 50 }]).hit, true);
});
test('未命中则穿透', () => {
  assert.equal(hitTest({ x: 100, y: 100 }, [{ x: 0, y: 0, width: 50, height: 50 }]).passthrough, true);
});
test('不透明时不穿透', () => {
  assert.equal(hitTest({ x: 100, y: 100 }, [], { transparent: false }).passthrough, false);
});
test('内容边界排除阴影', () => {
  const b = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { shadow: 10 });
  assert.deepEqual([b.x, b.y, b.width, b.height], [10, 10, 80, 80]);
});
test('内容边界支持不对称阴影', () => {
  const b = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { shadow: { left: 5, right: 5, top: 0, bottom: 20 } });
  assert.deepEqual([b.x, b.y, b.width, b.height], [5, 0, 90, 80]);
});
test('阴影比窗口还大时内容区归零', () => {
  assert.equal(contentBounds({ x: 0, y: 0, width: 10, height: 10 }, { shadow: 20 }).width, 0);
});
test('圆角半径不超过短边一半', () => {
  assert.equal(contentBounds({ x: 0, y: 0, width: 100, height: 20 }, { radius: 30 }).radius, 10);
});
test('点在阴影区穿透', () => {
  const content = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { shadow: 10 });
  assert.equal(hitTest({ x: 3, y: 50 }, [content]).passthrough, true);
});
test('点在内容区命中', () => {
  const content = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { shadow: 10 });
  assert.equal(hitTest({ x: 50, y: 50 }, [content]).hit, true);
});
test('圆角之外的空白穿透', () => {
  const content = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { radius: 20 });
  assert.equal(hitTest({ x: 1, y: 1 }, [content]).passthrough, true);
});
test('圆角的直边区域仍命中', () => {
  const content = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { radius: 20 });
  assert.equal(hitTest({ x: 50, y: 10 }, [content]).hit, true);
});
test('圆角内侧命中', () => {
  const content = contentBounds({ x: 0, y: 0, width: 100, height: 100 }, { radius: 20 });
  assert.equal(hitTest({ x: 15, y: 15 }, [content]).hit, true);
});
test('多个内容区任一命中即可', () => {
  assert.equal(hitTest({ x: 200, y: 10 }, [{ x: 0, y: 0, width: 50, height: 50 }, { x: 150, y: 0, width: 100, height: 100 }]).hit, true);
});

// ---------------------------------------------------------------- 多屏与隐藏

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

// ---------------------------------------------------------------- 拖动合并

test('每帧只保留一个位置', () => {
  const events = [
    { x: 0, y: 0, t: 0 },
    { x: 5, y: 5, t: 4 },
    { x: 10, y: 10, t: 8 },
  ];
  assert.equal(coalesceMoves(events, { frameMs: 10 }).length, 1);
});
test('合并后取该帧最后一个位置', () => {
  const events = [
    { x: 0, y: 0, t: 0 },
    { x: 10, y: 10, t: 8 },
  ];
  const out = coalesceMoves(events, { frameMs: 10 });
  assert.deepEqual([out[0].x, out[0].y], [10, 10]);
});
test('跨帧分别保留', () => {
  const events = [
    { x: 0, y: 0, t: 0 },
    { x: 5, y: 5, t: 15 },
    { x: 10, y: 10, t: 16 },
  ];
  const out = coalesceMoves(events, { frameMs: 10 });
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.frame), [0, 1]);
});
test('记录每帧合并了多少事件', () => {
  const events = [
    { x: 0, y: 0, t: 0 },
    { x: 1, y: 1, t: 3 },
    { x: 2, y: 2, t: 6 },
  ];
  assert.equal(coalesceMoves(events, { frameMs: 10 })[0].merged, 3);
});
test('乱序事件取时间最新', () => {
  const events = [
    { x: 10, y: 10, t: 8 },
    { x: 0, y: 0, t: 0 },
  ];
  assert.equal(coalesceMoves(events, { frameMs: 10 })[0].x, 10);
});
test('空事件返回空', () => {
  assert.deepEqual(coalesceMoves([]), []);
});
test('非法事件被忽略', () => {
  assert.equal(coalesceMoves([{ x: 'a', y: 0, t: 0 }]).length, 0);
});
test('帧间隔非法返回空', () => {
  assert.deepEqual(coalesceMoves([{ x: 0, y: 0, t: 0 }], { frameMs: 0 }), []);
});
