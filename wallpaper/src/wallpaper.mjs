
// 壁纸：填充模式、多屏、裁剪、切换
export function fit(image, screen, mode) {
  const rx = screen.width / image.width;
  const ry = screen.height / image.height;
  if (mode === "fill") { const s = Math.max(rx, ry); return { scale: s, crop: true }; }
  if (mode === "fit") { const s = Math.min(rx, ry); return { scale: s, crop: false }; }
  if (mode === "stretch") return { scale: null, stretch: true };
  return { scale: 1, tile: true };
}

// 多屏：每块屏可以有自己的壁纸，没配的用主的
export function perScreen(screens, config) {
  return screens.map((s) => ({ screen: s.id, image: config[s.id] ?? config.default ?? null }));
}

// 裁剪：填充模式下的偏移要能调，否则人脸可能被切掉
export function offset(image, screen, { x = 0.5, y = 0.5 } = {}) {
  const s = Math.max(screen.width / image.width, screen.height / image.height);
  const w = image.width * s, h = image.height * s;
  return { x: Math.round((w - screen.width) * x), y: Math.round((h - screen.height) * y) };
}

// 切换：切换壁纸要预加载，否则会先黑一下
export function prepare(next, current) {
  return { preload: next !== current, show: next };
}

// ===== 多显示器修复 =====
// 背景：绑定原来用系统按接入顺序分配的序号，拔插一次序号就变，两块屏的壁纸会互换。
// 绑定的键必须是稳定的硬件标识：硬件序列号 + 接口位置，同一物理显示器每次接入得到同一个键。

// 序列号读不到时用 EDID 描述块兜底，仍然比接入序号稳定：同一块屏、同一个口，值不变
function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

export function hardwareId(display) {
  const port = display.connector ?? display.port ?? "unknown";
  const serial = display.serial ?? hashString(display.edid ?? `${display.vendor ?? ""}:${display.model ?? ""}`);
  return `disp:${serial}@${port}`;
}

// 数据库两张表：bindings 记 屏幕键 -> 壁纸id，wallpapers 记壁纸id -> 文件本身。
// 旧记录的键是序号（"0"、"1"），首次拿到硬件信息时按当时的序号对应关系迁移成硬件键。
export function migrateBindings(bindings, displays) {
  const next = {};
  for (const [key, wallpaperId] of Object.entries(bindings)) {
    const byIndex = displays.find((d) => String(d.index) === key);
    next[byIndex ? hardwareId(byIndex) : key] = wallpaperId;
  }
  return next;
}

// 绑定与查询都走硬件键，displays 的接入顺序怎么变都不影响
export function bindWallpaper(bindings, display, wallpaperId) {
  return { ...bindings, [hardwareId(display)]: wallpaperId };
}

export function lookupWallpaper(bindings, display, fallback = null) {
  return bindings[hardwareId(display)] ?? fallback;
}

// ===== 分辨率变化：偏移按分区重算 =====
// 同一块屏换分辨率后，屏幕分区尺寸变了，旧的裁剪偏移不再适用（居中的人脸会被切到边上）。
// 只有分辨率真正变化的分区才重算；重算时机就是分辨率变化事件。
export function recomputeOnResolution(prev, next, image, anchor = { x: 0.5, y: 0.5 }) {
  const changed = prev.width !== next.width || prev.height !== next.height;
  return {
    changed,
    offset: changed ? offset(image, next, anchor) : null,
    screen: next,
  };
}

// 一次事件里可能有多块屏变化，逐块处理，未变化的保留原偏移
export function handleResolutionChange(prevScreens, nextScreens, image, layouts, anchor = { x: 0.5, y: 0.5 }) {
  return nextScreens.map((next) => {
    const key = hardwareId(next);
    const prev = prevScreens.find((p) => hardwareId(p) === key);
    if (!prev) return { key, changed: true, offset: offset(image, next, anchor), screen: next };
    const r = recomputeOnResolution(prev, next, image, anchor);
    return { key, ...r, offset: r.changed ? r.offset : layouts[key]?.offset ?? null };
  });
}

// ===== 拼接模式：两块屏拼成一个大桌面，壁纸要横跨两块 =====
// 不能各画各的，否则中间有接缝。把所有屏的并集当成一块虚拟屏来算，
// 接缝的位置由各屏在虚拟坐标系里的原点定出。
export function unionBounds(screens) {
  const x = Math.min(...screens.map((s) => s.x));
  const y = Math.min(...screens.map((s) => s.y));
  const right = Math.max(...screens.map((s) => s.x + s.width));
  const bottom = Math.max(...screens.map((s) => s.y + s.height));
  return { x, y, width: right - x, height: bottom - y };
}

// 拼接布局：整张图按 cover 铺满虚拟屏，每块屏按自己的原点裁出对应那一片
export function spanLayout(image, screens, anchor = { x: 0.5, y: 0.5 }) {
  const bounds = unionBounds(screens);
  const scale = Math.max(bounds.width / image.width, bounds.height / image.height);
  // 整图相对虚拟屏原点要裁掉的量（逻辑像素，正值）
  const crop = offset(image, bounds, anchor);
  return screens.map((s) => {
    const localX = s.x - bounds.x;
    const localY = s.y - bounds.y;
    return {
      key: hardwareId(s),
      scale,
      // 源图上的裁剪窗口：相邻屏的窗口首尾相接，接缝处像素连续
      src: {
        x: Math.round((crop.x + localX) / scale),
        y: Math.round((crop.y + localY) / scale),
        width: Math.round(s.width / scale),
        height: Math.round(s.height / scale),
      },
      dest: { x: 0, y: 0, width: s.width, height: s.height },
    };
  });
}

// ===== 混合缩放：按逻辑尺寸画，再缩放到物理尺寸 =====
// 一块 100% 一块 150% 时，若按物理像素解码绘制，高缩放屏上的壁纸看起来更小。
// 解码后的位图放在缓存里，逻辑尺寸变了必须重新解码。
export function decodeBitmap(cache, image, logicalWidth, logicalHeight) {
  const key = `${image.path}:${logicalWidth}x${logicalHeight}`;
  const hit = cache[key];
  if (hit) return { cache, bitmap: hit, decoded: false, key };
  const bitmap = { path: image.path, width: logicalWidth, height: logicalHeight };
  return { cache: { ...cache, [key]: bitmap }, bitmap, decoded: true, key };
}

// 绘制计划统一在逻辑坐标系里裁剪排版，物理尺寸由每块屏自己的 scale 换算
export function drawPlan(image, screen, anchor = { x: 0.5, y: 0.5 }) {
  const logical = { width: screen.logicalWidth, height: screen.logicalHeight };
  const crop = offset(image, logical, anchor);
  const scale = screen.scale ?? 1;
  return {
    key: hardwareId(screen),
    scale,
    logical: { width: logical.width, height: logical.height, crop },
    physical: {
      width: Math.round(logical.width * scale),
      height: Math.round(logical.height * scale),
    },
  };
}

// 观感一致性：实际换算比例相对每块屏声明缩放的偏差，修复后应只剩取整误差（远小于两成）。
// 旧做法按物理像素解码、全用 1 倍绘制，在 1.5 倍屏上这项偏差会达到三分之一。
export function scaleDrift(plans) {
  return Math.max(...plans.map((p) => {
    const actual = p.physical.width / p.logical.width;
    return Math.abs(actual - p.scale) / p.scale;
  }));
}

// ===== 方案取舍 =====
// 两条可对照的路：每屏独立配置（自由但要逐块调），全屏拼接一张（统一但难对齐）。
// 按配置成本与观感一致两个指标各算一次分，成本越低、一致性越高越好。
export function scoreStrategy(name, { configCost, consistencyError }) {
  return {
    name,
    // 两项都折算成越低越优的代价，等权相加
    cost: configCost + consistencyError,
    configCost,
    consistencyError,
  };
}

export function chooseStrategy(options) {
  const scored = options.map((o) => scoreStrategy(o.name, o.metrics));
  return { scored, pick: scored.reduce((a, b) => (b.cost < a.cost ? b : a)).name };
}

// 同一套屏幕配置重放两次要给同样的布局：排序键固定、无随机分支
export function replayLayout(screens, image, anchor = { x: 0.5, y: 0.5 }) {
  const ordered = [...screens].sort((a, b) => hardwareId(a).localeCompare(hardwareId(b)));
  return spanLayout(image, ordered, anchor);
}
