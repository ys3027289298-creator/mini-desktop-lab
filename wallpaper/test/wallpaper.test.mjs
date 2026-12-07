
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fit, perScreen, offset, prepare,
  hardwareId, migrateBindings, bindWallpaper, lookupWallpaper,
  recomputeOnResolution, handleResolutionChange,
  unionBounds, spanLayout, replayLayout,
  decodeBitmap, drawPlan, scaleDrift,
  scoreStrategy, chooseStrategy,
} from '../src/wallpaper.mjs';

const screen = { width: 1920, height: 1080 };
test('填充取较大比例', () => {
  assert.equal(fit({ width: 1000, height: 1000 }, screen, 'fill').crop, true);
});
test('适应取较小比例', () => {
  assert.equal(fit({ width: 1000, height: 1000 }, screen, 'fit').crop, false);
});
test('拉伸不缩放', () => {
  assert.equal(fit({ width: 100, height: 100 }, screen, 'stretch').stretch, true);
});
test('平铺不缩放', () => {
  assert.equal(fit({ width: 100, height: 100 }, screen, 'tile').tile, true);
});
test('每屏各自的壁纸', () => {
  const r = perScreen([{ id: 'a' }, { id: 'b' }], { a: 'x.jpg', default: 'd.jpg' });
  assert.equal(r[1].image, 'd.jpg');
});
test('没有配置用默认', () => {
  assert.equal(perScreen([{ id: 'z' }], { default: 'd.jpg' })[0].image, 'd.jpg');
});
test('偏移可调', () => {
  const r = offset({ width: 1000, height: 1000 }, screen, { x: 0, y: 0 });
  assert.equal(r.x, 0);
});
test('居中偏移为正', () => {
  // 方图在 1920x1080 上宽度正好铺满，水平偏移为零，垂直方向才有溢出
  assert.ok(offset({ width: 1000, height: 1000 }, screen).y > 0);
});
test('换了才预加载', () => {
  assert.equal(prepare('b', 'a').preload, true);
});
test('没换不预加载', () => {
  assert.equal(prepare('a', 'a').preload, false);
});

// ===== 硬件标识绑定：拔插不再互换 =====
const monitorA = { index: 0, serial: 'SN-A100', connector: 'HDMI-1', vendor: 'ACME', model: 'X27' };
const monitorB = { index: 1, serial: 'SN-B200', connector: 'DP-2', vendor: 'ACME', model: 'X24' };

test('同一物理屏换接入序号，硬件键不变', () => {
  const replugged = { ...monitorA, index: 2 };
  assert.equal(hardwareId(monitorA), hardwareId(replugged));
  assert.notEqual(hardwareId(monitorA), hardwareId(monitorB));
});
test('同序列号插在不同口得到不同键：换线要重配', () => {
  assert.notEqual(hardwareId(monitorA), hardwareId({ ...monitorA, connector: 'DP-3' }));
});
test('没有序列号时 EDID 兜底仍稳定', () => {
  const d1 = { index: 0, edid: 'edid-block-7', connector: 'HDMI-1' };
  const d2 = { index: 1, edid: 'edid-block-7', connector: 'HDMI-1' };
  assert.equal(hardwareId(d1), hardwareId(d2));
});
test('绑定后序号对调，壁纸仍跟着物理屏走', () => {
  let bindings = {};
  bindings = bindWallpaper(bindings, monitorA, 'face.jpg');
  bindings = bindWallpaper(bindings, monitorB, 'mountain.jpg');
  // 拔掉再插回来，系统把序号反过来分配
  const swapped = [{ ...monitorB, index: 0 }, { ...monitorA, index: 1 }];
  assert.equal(lookupWallpaper(bindings, swapped[1]), 'face.jpg');
  assert.equal(lookupWallpaper(bindings, swapped[0]), 'mountain.jpg');
});
test('旧的序号键迁移成硬件键，且迁移幂等', () => {
  const legacy = { 0: 'face.jpg', 1: 'mountain.jpg' };
  const once = migrateBindings(legacy, [monitorA, monitorB]);
  assert.equal(once[hardwareId(monitorA)], 'face.jpg');
  assert.deepEqual(migrateBindings(once, [monitorA, monitorB]), once);
});
test('查不到绑定回退默认壁纸', () => {
  assert.equal(lookupWallpaper({}, monitorA, 'default.jpg'), 'default.jpg');
});

// ===== 分辨率变化：偏移重算 =====
test('分辨率变了才重算偏移', () => {
  const image = { width: 1000, height: 1000 };
  const r = recomputeOnResolution(
    { width: 1920, height: 1080 },
    { width: 1280, height: 720 },
    image
  );
  assert.equal(r.changed, true);
  assert.deepEqual(r.offset, offset(image, { width: 1280, height: 720 }));
});
test('分辨率没变不动偏移', () => {
  const r = recomputeOnResolution(
    { width: 1920, height: 1080 },
    { width: 1920, height: 1080 },
    { width: 1000, height: 1000 }
  );
  assert.equal(r.changed, false);
  assert.equal(r.offset, null);
});
test('事件里只有变化的屏重算，没变化的保留原偏移', () => {
  const image = { width: 1000, height: 1000 };
  const a0 = { ...monitorA, width: 1920, height: 1080, x: 0, y: 0 };
  const b0 = { ...monitorB, width: 1920, height: 1080, x: 1920, y: 0 };
  const a1 = { ...a0, width: 2560, height: 1440 };
  const layouts = { [hardwareId(b0)]: { offset: { x: 111, y: 222 } } };
  const results = handleResolutionChange([a0, b0], [a1, b0], image, layouts);
  const ra = results.find((r) => r.key === hardwareId(monitorA));
  const rb = results.find((r) => r.key === hardwareId(monitorB));
  assert.equal(ra.changed, true);
  assert.deepEqual(ra.offset, offset(image, a1));
  assert.equal(rb.changed, false);
  assert.deepEqual(rb.offset, { x: 111, y: 222 });
});

// ===== 拼接模式：接缝对得上 =====
const dual = [
  { ...monitorA, x: 0, y: 0, width: 1920, height: 1080 },
  { ...monitorB, x: 1920, y: 0, width: 1920, height: 1080 },
];
test('并集按相对位置算总宽', () => {
  assert.deepEqual(unionBounds(dual), { x: 0, y: 0, width: 3840, height: 1080 });
});
test('拼接时相邻屏的源窗口首尾相接，接缝连续', () => {
  const image = { width: 3840, height: 1080 };
  const [left, right] = spanLayout(image, dual);
  assert.equal(left.src.x + left.src.width, right.src.x);
  assert.equal(left.src.y, right.src.y);
  assert.equal(left.scale, right.scale);
});
test('上下拼接的接缝同样连续', () => {
  const stacked = [
    { ...monitorA, x: 0, y: 0, width: 1080, height: 1920 },
    { ...monitorB, x: 0, y: 1920, width: 1080, height: 1920 },
  ];
  const [top, bottom] = spanLayout({ width: 1080, height: 3840 }, stacked);
  assert.equal(top.src.y + top.src.height, bottom.src.y);
});
test('cover 放大的图，源窗口不越出图片边界', () => {
  const image = { width: 4000, height: 1000 };
  for (const part of spanLayout(image, dual)) {
    assert.ok(part.src.x >= 0 && part.src.y >= 0);
    assert.ok(part.src.x + part.src.width <= image.width);
    assert.ok(part.src.y + part.src.height <= image.height);
  }
});

// ===== 混合缩放：逻辑尺寸绘制，物理尺寸换算 =====
test('位图按逻辑尺寸缓存，尺寸不变命中、变了重新解码', () => {
  const image = { path: 'face.jpg' };
  const r1 = decodeBitmap({}, image, 1920, 1080);
  assert.equal(r1.decoded, true);
  const r2 = decodeBitmap(r1.cache, image, 1920, 1080);
  assert.equal(r2.decoded, false);
  const r3 = decodeBitmap(r2.cache, image, 2560, 1440);
  assert.equal(r3.decoded, true);
});
test('绘制计划在逻辑坐标系裁剪，物理宽按各自缩放换算', () => {
  const image = { width: 1000, height: 1000 };
  const p100 = drawPlan(image, { ...monitorA, logicalWidth: 1920, logicalHeight: 1080, scale: 1 });
  const p150 = drawPlan(image, { ...monitorB, logicalWidth: 1920, logicalHeight: 1080, scale: 1.5 });
  assert.deepEqual(p100.logical, p150.logical);
  assert.equal(p100.physical.width, 1920);
  assert.equal(p150.physical.width, 2880);
});
test('换算偏差只剩取整误差，不超过两成', () => {
  const image = { width: 1000, height: 1000 };
  const plans = [
    drawPlan(image, { ...monitorA, logicalWidth: 1920, logicalHeight: 1080, scale: 1 }),
    drawPlan(image, { ...monitorB, logicalWidth: 1920, logicalHeight: 1080, scale: 1.5 }),
  ];
  assert.ok(scaleDrift(plans) <= 0.2);
  assert.ok(scaleDrift(plans) < 0.01);
});

// ===== 方案取舍与确定性 =====
test('两条路按配置成本与观感一致性打分，挑总代价低的', () => {
  const { pick, scored } = chooseStrategy([
    { name: 'per-screen', metrics: { configCost: 0.6, consistencyError: 0.3 } },
    { name: 'span', metrics: { configCost: 0.2, consistencyError: 0.5 } },
  ]);
  assert.equal(pick, 'span');
  assert.equal(scored.length, 2);
  assert.equal(scoreStrategy('x', { configCost: 1, consistencyError: 2 }).cost, 3);
});
test('同一套屏幕配置重放两次，布局完全一致', () => {
  const image = { width: 3840, height: 1080 };
  const shuffled = [dual[1], dual[0]];
  const first = replayLayout(dual, image);
  const second = replayLayout(shuffled, image);
  assert.deepEqual(first, second);
});
