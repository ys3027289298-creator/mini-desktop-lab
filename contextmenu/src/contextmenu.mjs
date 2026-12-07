
// 右键菜单：夹取定位、项状态（置灰 vs 隐藏）、基于原始列表的键盘导航、
// 选择上下文文案、事件三段顺序（捕获关闭 / 阻止冒泡）、危险删除二次确认、
// 确定性重放，以及「禁用项隐藏」与「禁用项置灰」两种策略的误点率 / 可用性仿真。
//
// 事故链：菜单跟着鼠标坐标走，贴右 / 下边缘时超出视口被裁掉，看到的行和
// 能点的行对不上；禁用项被直接隐藏而不是置灰，后面的项整体上移，用户记着
// 删除在第五行，点第五行命中的却是第七项；键盘导航基于渲染后的列表，跳过了
// 渲染列表里已经不存在的隐藏项，索引还带着偏移；多选三行时删除文案仍是单数；
// 文档上的外部关闭与项点击顺序反了，先关后点。三起误删之后加了写明条数的
// 二次确认。下面每个函数都是这条链上的一个可自检判据，且全部是纯函数、
// 不持有跨调用的残留状态。

export const METRICS = Object.freeze({
  positionRule: 'clamp_min', // left = min(鼠标横坐标, 视口宽 - 菜单宽)，上边同理
  flipRule: 'computed_lt_pointer', // 翻的判据：夹出来的位置严格小于鼠标位置
  disabledRule: 'gray_keep_slot', // 禁用项保留行位、置灰、不响应
  hiddenRule: 'remove_only_hidden', // 只有 hidden（业务上不该出现）才移出渲染列表
  keyboardSource: 'original_list', // 键盘导航与索引基于原始列表
  selectionContext: 'builder_argument', // 选择集作为参数传进菜单构建函数
  outsideClosePhase: 'capture', // 外部关闭挂文档捕获阶段
  itemClickPropagation: 'stop', // 菜单项点击在目标阶段 stopPropagation
  confirmShowsCount: true, // 二次确认文案写明要删几条
  replayDeterministic: true, // 同一事件序列重放两次，轨迹逐字段相同
  simSeed: 20261208,
  simTrials: 20000,
});

// ---- 1. 定位：夹进取值 + 翻转标记 ----

// 菜单宽高固定、位置跟着鼠标走时，贴边必然超出视口。夹的方式就是题目给的
// 那条：左边取「鼠标横坐标」和「视口宽减菜单宽」的较小者；上边同理。
// Math.max(0, ...) 只在菜单比视口还宽时把可用余量托到 0，避免负坐标。
// flippedX / flippedY 的判据是夹完的位置是否小于鼠标位置：
// 小于说明菜单被夹到了指针的左 / 上方，即发生了往左 / 往上翻。
export function place(x, y, size, view) {
  const left = Math.min(x, Math.max(0, view.width - size.width));
  const top = Math.min(y, Math.max(0, view.height - size.height));
  return { left, top, flippedX: left < x, flippedY: top < y };
}

// 按条目数估一个固定菜单尺寸（真实组件里由布局测量给出，纯逻辑层用它做重放）。
export function defaultMenuSize(list, { rowHeight = 36, padding = 12, width = 224 } = {}) {
  return { width, height: Math.max(rowHeight, list.length * rowHeight + padding) };
}

// ---- 2. 项状态：禁用置灰保位，隐藏才移除 ----

export function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

// hidden 是业务判据：这项在当前上下文里根本不该出现（如平台不支持的能力）。
export function isHiddenItem(item) {
  return !!item && item.hidden === true;
}

// disabled 是可用性判据：这项在，但现在不能用（如没有选中项时的删除）。
// 兼容三种写法：原始标志 disabled / enabled:false，以及 items() 装饰出的 clickable:false。
export function isDisabledItem(item) {
  return !!item
    && (item.disabled === true || item.enabled === false || item.clickable === false);
}

// 键盘 / 点击能不能落到这项上：隐藏和禁用都不行，但两者在列表里的身份不同
// （隐藏项不产生行，禁用项产生灰行），导航必须在原始列表上判这个谓词。
export function isNavigableItem(item) {
  return !!item && !isHiddenItem(item) && !isDisabledItem(item);
}

// 保留的基础 API：给整份列表做状态装饰，一项都不删。
// clickable 同时反映禁用与隐藏；位置（数组下标）原样保留，菜单不会因为状态跳动。
export function items(list) {
  return list.map((i) => ({ ...i, clickable: i.disabled !== true && i.hidden !== true }));
}

// 渲染行模型。strategy:
//   'gray'（正确做法）—— 只有 hidden 不产生行；disabled 保留行、grayed=true、不可点；
//   'hide-disabled'（事故里的旧做法）—— disabled 也直接从行里删掉，后面的行上移。
// 每行都带 originalIndex（它在原始列表里的下标）和 rowIndex（渲染行号），
// 点击与键盘的身份一律用 originalIndex，绝不用渲染行号。
export function layoutRows(list, strategy = 'gray') {
  const rows = [];
  list.forEach((item, originalIndex) => {
    if (isHiddenItem(item)) return;
    if (strategy === 'hide-disabled' && isDisabledItem(item)) return;
    const grayed = strategy === 'gray' && isDisabledItem(item);
    rows.push({
      ...item,
      originalIndex,
      rowIndex: rows.length,
      visible: true,
      grayed,
      clickable: !grayed && isNavigableItem(item),
    });
  });
  return rows;
}

// 正确渲染模型 = 置灰保位。
export function buildRows(list) {
  return layoutRows(list, 'gray');
}

// 原始下标 ↔ 渲染行号的映射。hidden 项在 originalToRow 里是 -1；
// 「基于渲染列表导航」和「基于原始列表导航」的全部差别就是这个偏移量。
export function indexMap(list, strategy = 'gray') {
  const rows = layoutRows(list, strategy);
  const rowToOriginal = rows.map((r) => r.originalIndex);
  const originalToRow = list.map((_, originalIndex) => (
    rowToOriginal.indexOf(originalIndex)
  ));
  return { rowToOriginal, originalToRow };
}

// ---- 3. 键盘导航：在原始列表上跳过禁用与隐藏，循环 ----

export function navigableIndexes(list) {
  const ok = [];
  list.forEach((item, index) => {
    if (isNavigableItem(item)) ok.push(index);
  });
  return ok;
}

export function firstNavigable(list) {
  const ok = navigableIndexes(list);
  return ok.length ? ok[0] : -1;
}

export function lastNavigable(list) {
  const ok = navigableIndexes(list);
  return ok.length ? ok[ok.length - 1] : -1;
}

// 保留的基础 API：move(list, index, dir) -> { index }。
// list 可以是原始项（带 disabled / hidden），也可以是 items() 装饰过的列表
// （带 clickable）；返回的 index 永远是传入列表的原始下标。
// 旧实现只认 clickable===false，喂原始列表时隐藏项会被当成可导航 ——
// 现在谓词统一走 isNavigableItem，禁用和隐藏都跳过。
export function move(list, index, dir) {
  const ok = navigableIndexes(list);
  if (!ok.length) return { index: -1 };
  const step = dir < 0 ? -1 : 1;
  const at = ok.indexOf(index);
  let next;
  if (at < 0) {
    // 当前光标不在可导航项上（刚打开、或索引来自上一份残留状态）：
    // 向下从第一个开始，向上从最后一个开始。
    next = step < 0 ? ok[ok.length - 1] : ok[0];
  } else {
    next = ok[(at + step + ok.length) % ok.length];
  }
  return { index: next };
}

// 把按键翻译成导航结果，供控制器 / 重放共用。
export function handleKey(list, cursor, key) {
  if (key === 'ArrowDown' || key === 'down' || key === 'Down') {
    return { ...move(list, cursor, 1), key: 'ArrowDown' };
  }
  if (key === 'ArrowUp' || key === 'up' || key === 'Up') {
    return { ...move(list, cursor, -1), key: 'ArrowUp' };
  }
  if (key === 'Home') return { index: firstNavigable(list), key: 'Home' };
  if (key === 'End') return { index: lastNavigable(list), key: 'End' };
  if (key === 'Escape' || key === 'esc') return { index: cursor, close: true, reason: 'esc', key: 'Escape' };
  if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
    if (isNavigableItem(list[cursor])) return { index: cursor, activate: true, key };
    return { index: -1, activate: false, reason: 'not_navigable', key };
  }
  return { index: cursor, key: key ?? null, handled: false };
}

// ---- 4. 选择上下文：选择集传进构建函数，删除文案才带条数 ----

// 选择集可以是数组 / Set / Map / 数字（条数）/ 字符串（单个 id）/
// { selection | selected | ids | rows, selectionSize | count } 上下文对象。
export function normalizeSelection(context) {
  if (context == null) return { ids: [], size: 0 };
  if (typeof context === 'number') {
    return { ids: [], size: Number.isFinite(context) && context > 0 ? Math.floor(context) : 0 };
  }
  if (typeof context === 'string') {
    return context ? { ids: [context], size: 1 } : { ids: [], size: 0 };
  }
  if (context instanceof Set || context instanceof Map) {
    return { ids: [...context.keys()], size: context.size };
  }
  if (Array.isArray(context)) {
    return { ids: [...context], size: context.length };
  }
  if (typeof context === 'object') {
    const raw = context.selection ?? context.selected ?? context.ids ?? context.rows ?? null;
    let ids = [];
    if (raw != null) ids = normalizeSelection(raw).ids;
    const size = Number.isInteger(context.selectionSize)
      ? context.selectionSize
      : Number.isInteger(context.count)
        ? context.count
        : (Number.isInteger(context.selectedCount) ? context.selectedCount : ids.length);
    return { ids, size: Math.max(0, Number(size) || 0) };
  }
  return { ids: [], size: 0 };
}

// 只取条数的便捷入口。
export function selectionSize(selection) {
  return normalizeSelection(selection).size;
}

// 条数文案的三种口径：菜单主文案用「删除选中的 N 项」，
// 紧凑口径「删除 N 项」与确认按钮一致，括号口径用于角标式展示。
export function formatDeleteLabel(count, style = 'selected') {
  const n = selectionSize(count);
  if (n <= 0) return '删除';
  if (style === 'compact') return `删除 ${n} 项`;
  if (style === 'paren') return `删除（${n}）`;
  return `删除选中的 ${n} 项`;
}

export function deleteLabel(count) {
  return formatDeleteLabel(count, 'selected');
}

// 哪些条目是「带选择条数的删除」：显式标记，或 id/action/role 约定，
// 或原始文案恰好是「删除」。「删除全部 / 彻底删除」这类带后缀的文案不自动改写，
// 避免把另一个危险动作的文案张冠李戴。
export function isDeleteEntry(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.countAware === true || item.selectionAware === true) return true;
  if (item.id === 'delete' || item.action === 'delete' || item.role === 'delete') return true;
  return normalizeText(item.label) === '删除';
}

// 一份贴近事故场景的默认菜单：删除固定在第五行（原始下标 4），
// 它上面有四个常被业务禁用的项 —— 禁用一旦被隐藏，第五行的记忆就会错位。
export const DEFAULT_ITEMS = Object.freeze([
  { id: 'open', label: '打开' },
  { id: 'open-new', label: '在新窗口打开' },
  { id: 'preview', label: '快速预览' },
  { id: 'download', label: '下载' },
  { id: 'delete', label: '删除', danger: true, countAware: true },
  { id: 'rename', label: '重命名' },
  { id: 'cut', label: '剪切' },
  { id: 'copy', label: '复制' },
  { id: 'properties', label: '属性' },
  // 另一个危险项：错位点击一旦落到它身上，误点就升级成误删。
  { id: 'purge', label: '彻底删除', danger: true },
]);

// 菜单构建函数。约定签名 buildContextMenu(list, context)，与本模块
// items(list) / move(list, ...) 的 list-first 风格一致；
// 也允许 buildContextMenu(context) 这种把选择上下文直接当首参的简写
// （此时用 DEFAULT_ITEMS 作为菜单列表）。
// 不传上下文（或条数为 0）时，删除项保持默认文案「删除」——
// 「不传就只能显示默认文案」是特性不是 bug：上下文必须由调用方显式传入。
export function buildContextMenu(list = DEFAULT_ITEMS, context) {
  let itemList = list;
  let ctx = context;
  if (!Array.isArray(itemList)) {
    ctx = itemList;
    itemList = DEFAULT_ITEMS;
  }
  if (ctx == null) ctx = {};
  const { ids, size } = normalizeSelection(ctx);

  const builtItems = itemList.map((raw, originalIndex) => {
    const item = { ...raw, originalIndex };
    if (isDeleteEntry(item)) {
      item.selectionCount = size;
      item.selectionIds = ids;
      if (size > 0) {
        if (typeof raw.countLabel === 'string' && raw.countLabel.includes('{n}')) {
          item.label = raw.countLabel.replaceAll('{n}', String(size));
        } else if (typeof raw.countLabel === 'string') {
          item.label = raw.countLabel;
        } else {
          item.label = formatDeleteLabel(size, raw.labelStyle ?? 'selected');
        }
        item.compactLabel = formatDeleteLabel(size, 'compact');
      }
    }
    return item;
  });

  return {
    items: builtItems,
    rows: buildRows(itemList),
    selectionIds: ids,
    selectionSize: size,
    deleteItem: builtItems.find(isDeleteEntry) ?? null,
  };
}

// 语义别名，方便按「构建菜单」的直觉导入。
export const buildMenu = buildContextMenu;
export const createContextMenu = buildContextMenu;

// ---- 5. 二次确认：文案写明条数，默认焦点落在取消 ----

export function deleteConfirmSpec(context = {}) {
  const size = typeof context === 'number'
    ? selectionSize(context)
    : selectionSize(context?.selection ?? context);
  return Object.freeze({
    kind: 'contextmenu-delete-confirm',
    destructive: true,
    title: '删除确认',
    message: size > 0
      ? `即将删除选中的 ${size} 项记录，删除后不可恢复。`
      : '即将删除该项记录，删除后不可恢复。',
    count: size,
    confirm: {
      label: size > 0 ? `删除 ${size} 项` : '删除',
      tone: 'danger',
      role: 'confirm',
    },
    cancel: { label: '取消', tone: 'neutral', role: 'cancel' },
    defaultAction: 'cancel',
    initialFocus: 'cancel',
  });
}

// 审计确认规格：条数没进按钮文案、危险操作没用 danger 色、默认动作 / 初始焦点
// 落在删除上，都会在误点那一刻失效。
const GENERIC_CONFIRM_LABELS = new Set(['确认', '确定', '取消', '关闭', '是', '否', '继续', '好的']);

export function auditDeleteConfirm(spec) {
  const issues = [];
  if (!spec || !spec.confirm || !spec.cancel) {
    issues.push('missing_action');
    return issues;
  }
  if (spec.destructive && spec.confirm.tone !== 'danger') issues.push('missing_danger_tone');
  if (spec.cancel?.tone === 'danger') issues.push('cancel_danger_tone');
  const label = normalizeText(spec.confirm.label);
  const cancel = normalizeText(spec.cancel.label);
  if (!label || !cancel || label === cancel || label.includes(cancel) || cancel.includes(label)) {
    issues.push('ambiguous_labels');
  }
  // 危险操作只写「确认 / 取消」这种代词式文案，误点瞬间用户分不清动作与后果。
  if (spec.destructive && GENERIC_CONFIRM_LABELS.has(label) && GENERIC_CONFIRM_LABELS.has(cancel)) {
    if (!issues.includes('ambiguous_labels')) issues.push('ambiguous_labels');
  }
  if (spec.destructive && spec.count > 0 && !label.includes(String(spec.count))) {
    issues.push('count_missing_from_label');
  }
  if (spec.destructive && spec.defaultAction !== 'cancel') issues.push('unsafe_default');
  if (spec.destructive && spec.initialFocus !== 'cancel') issues.push('focus_on_danger');
  return issues;
}

// 删除执行闸门：未确认一行都不删；确认后删除条数以构建时传入的选择上下文为准，
// 并留日志。纯函数，日志由调用方持有，重放时每一步都可核对。
export function executeDelete({ confirmed = false, count = 0, selectionIds = [], log = [] } = {}) {
  const deletedCount = Math.max(0, Number(count) || selectionIds.length || 0);
  if (!confirmed) {
    const entry = { ok: false, reason: 'unconfirmed', deleted: 0, at: log.length };
    log.push(entry);
    return { ok: false, reason: 'unconfirmed', deleted: 0, log, entry };
  }
  const entry = { ok: true, reason: 'confirmed', deleted: deletedCount, at: log.length };
  log.push(entry);
  return { ok: true, reason: 'confirmed', deleted: deletedCount, ids: [...selectionIds], log, entry };
}

// 保留的基础关闭判定：外部 / Esc / 滚动 / 失焦都要关，点内部不关。
export function close(reason) {
  return { closed: ['outside', 'esc', 'scroll', 'blur'].includes(reason) };
}

// ---- 6. 事件流三段：捕获 → 目标 → 冒泡 的可自检模型 ----

// 一个最小事件树：节点有父子关系和分阶段监听器，dispatch 按 DOM 事件流的
// 三段顺序触发，并尊重 stopPropagation / stopImmediatePropagation。
// 仓库是纯逻辑自检（node:test，没有浏览器），用它把「关闭挂捕获、项点击
// 阻止冒泡」的顺序做成可断言的行为，而不是只在 README 里口头描述。
export function createEventGraph() {
  const nodes = new Map();

  function addNode(id, parentId = null) {
    if (nodes.has(id)) return nodes.get(id);
    const node = { id, parentId, listeners: [] };
    nodes.set(id, node);
    return node;
  }

  function on(nodeId, type, handler, { capture = false } = {}) {
    const node = nodes.get(nodeId);
    if (!node) throw new Error(`createEventGraph: 未知节点 ${nodeId}`);
    const record = { type, capture, handler };
    node.listeners.push(record);
    return () => {
      node.listeners = node.listeners.filter((l) => l !== record);
    };
  }

  // 返回 [目标, 父, ..., 根]。
  function pathToRoot(id) {
    const path = [];
    let current = nodes.get(id);
    while (current) {
      path.push(current);
      current = current.parentId ? nodes.get(current.parentId) ?? null : null;
    }
    return path;
  }

  function dispatch(type, targetId) {
    const target = nodes.get(targetId);
    if (!target) throw new Error(`createEventGraph: 未知目标 ${targetId}`);
    const path = pathToRoot(targetId);
    const rootToTarget = [...path].reverse();
    const event = {
      type,
      target: targetId,
      currentTarget: null,
      defaultPrevented: false,
      _stopped: false,
      _immediate: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
      stopImmediatePropagation() { this._stopped = true; this._immediate = true; },
    };
    const fired = [];
    const invoke = (node, record, segment) => {
      event.currentTarget = node.id;
      record.handler(event);
      fired.push({
        node: node.id,
        type,
        listenerPhase: record.capture ? 'capture' : 'bubble',
        segment,
        stopped: event._stopped,
      });
    };

    // 捕获段：根 → 目标的祖先上的捕获监听器（文档的外部关闭在这里）。
    for (const node of rootToTarget.slice(0, -1)) {
      if (event._stopped) break;
      for (const record of node.listeners) {
        if (record.type !== type || !record.capture) continue;
        invoke(node, record, 'capture');
        if (event._immediate) break;
      }
    }
    // 目标段：目标自身的监听器按注册顺序触发（捕获 / 冒泡标记在目标段不区分）。
    if (!event._stopped) {
      for (const record of target.listeners) {
        if (record.type !== type) continue;
        invoke(target, record, 'target');
        if (event._immediate) break;
      }
    }
    // 冒泡段：目标 → 根的祖先上的冒泡监听器。
    if (!event._stopped) {
      for (const node of path.slice(1)) {
        for (const record of node.listeners) {
          if (record.type !== type || record.capture) continue;
          invoke(node, record, 'bubble');
          if (event._immediate) break;
        }
        if (event._stopped) break;
      }
    }
    return { event, fired };
  }

  return { addNode, on, dispatch, getNode: (id) => nodes.get(id) };
}

// 按正确接线搭一棵菜单事件树：
//   document（捕获：外部关闭判定）
//     ├─ outside（菜单外的页面节点）
//     └─ menu
//          └─ item:<id> …（目标段：stopPropagation + 执行动作）
// 另在 document 上挂一个普通冒泡监听，用来证明项点击的 stopPropagation
// 把冒泡段整个挡掉。log 是带顺序的接线记录，测试直接断言它的相位序列。
export function createContextMenuGraph({ items = DEFAULT_ITEMS, onAction = null, onClose = null } = {}) {
  const graph = createEventGraph();
  graph.addNode('document');
  graph.addNode('outside', 'document');
  graph.addNode('menu', 'document');

  const itemNodes = items.map((item, originalIndex) => {
    const id = `item:${item.id ?? originalIndex}`;
    graph.addNode(id, 'menu');
    return { id, item, originalIndex };
  });
  const insideIds = new Set(['menu', ...itemNodes.map((n) => n.id)]);
  const log = [];
  let open = true;

  // 外部关闭挂捕获阶段：它在事件流最前面跑，但判定必须基于「目标在不在菜单内」。
  // 菜单内的点击（目标是 menu 或某个 item）一律放行，绝不在这一步关菜单。
  graph.on('document', 'click', (event) => {
    const inside = insideIds.has(event.target);
    log.push({ seq: log.length, phase: 'capture', node: 'document', target: event.target, inside });
    if (!inside) {
      open = false;
      onClose?.('outside');
      log.push({ seq: log.length, phase: 'capture', action: 'close', reason: 'outside' });
    }
  }, { capture: true });

  // 菜单项点击：先阻止冒泡（文档上的冒泡关闭 / 委托不会再触发），再执行动作。
  // 这样一次项点击的可观察顺序是：文档捕获判定（inside，不关）→ 项动作。
  for (const { id, item, originalIndex } of itemNodes) {
    graph.on(id, 'click', (event) => {
      event.stopPropagation();
      log.push({ seq: log.length, phase: 'target', node: id, originalIndex, itemId: item.id });
      onAction?.({ item, originalIndex, event });
    });
  }

  // 文档冒泡监听：只有点菜单外节点（或菜单空白根）时才会到达。
  graph.on('document', 'click', () => {
    log.push({ seq: log.length, phase: 'bubble', node: 'document' });
  }, { capture: false });

  return {
    graph,
    log,
    itemNodes,
    isOpen: () => open,
    click(targetId) {
      return graph.dispatch('click', targetId);
    },
  };
}

// 不依赖事件树的纯顺序判定：给定一次点击的目标归属，直接给出三个阶段里
// 各监听器的动作计划与最终结果，方便在控制器 / 探针里断言事件顺序。
export function clickPlan({ target = 'outside', menuRoot = 'menu', item = null, stopOnItem = true } = {}) {
  const inside = target === menuRoot || target === 'inside' || item != null
    || (typeof target === 'string' && target.startsWith('item:'));
  const order = [{ phase: 'capture', listener: 'document:outside-close', decision: inside ? 'inside-keep-open' : 'close' }];
  if (!inside) {
    order.push({ phase: 'bubble', listener: 'document:bubble-handler' });
    return { closed: true, reason: 'outside', action: null, order };
  }
  order.push({
    phase: 'target',
    listener: 'item:click',
    action: item?.id ?? (typeof target === 'string' && target.startsWith('item:') ? target.slice(5) : null),
    stopPropagation: stopOnItem,
  });
  if (!stopOnItem) order.push({ phase: 'bubble', listener: 'document:bubble-handler' });
  return { closed: false, reason: null, action: order[1].action, order };
}

// ---- 7. 确定性重放：同一份事件跑两遍，菜单项与动作完全一致 ----

function resolveItemIndex(list, event) {
  if (Number.isInteger(event.index)) return event.index;
  if (event.id != null) {
    const byId = list.findIndex((item) => item?.id === event.id);
    if (byId >= 0) return byId;
  }
  if (event.label != null) {
    const wanted = normalizeText(event.label);
    const byLabel = list.findIndex((item) => normalizeText(item?.label) === wanted);
    if (byLabel >= 0) return byLabel;
  }
  return -1;
}

// 事件序列：
//   { type:'open', x, y, view?, menuSize?, context? }
//   { type:'keydown', key }
//   { type:'document-click', target }              // 'outside' | 'menu' | 'item:<id>'
//   { type:'item-click', index | id | label }
//   { type:'confirm', accepted }
//   { type:'close', reason }
// 状态全部是本次调用的局部变量，不读不写模块级状态 —— 这是「重放两次给同样
// 菜单项」的前提；若渲染用了残留状态，两次轨迹必然在 labels / cursor 上分叉。
export function replay(events, options = {}) {
  const list = options.items ?? DEFAULT_ITEMS;
  const view = options.view ?? { width: 1280, height: 800 };
  const menuSize = options.menuSize ?? defaultMenuSize(list);
  const deleteLog = [];

  const state = {
    open: false,
    pos: null,
    cursor: -1,
    context: { selectionIds: [], selectionSize: 0 },
    menu: null,
    pendingConfirm: null,
    lastAction: null,
    deleted: [],
    closedReason: null,
  };
  const trace = [];
  const push = (step) => trace.push({ step: trace.length, ...step });

  for (const event of events ?? []) {
    switch (event.type) {
      case 'open': {
        const context = event.context ?? options.context ?? {};
        const menu = buildContextMenu(list, context);
        const size = event.menuSize ?? menuSize;
        const pos = place(event.x ?? 0, event.y ?? 0, size, event.view ?? view);
        state.open = true;
        state.pos = pos;
        state.cursor = -1;
        state.context = { selectionIds: menu.selectionIds, selectionSize: menu.selectionSize };
        state.menu = menu;
        state.pendingConfirm = null;
        state.closedReason = null;
        push({
          type: 'open',
          x: event.x ?? 0,
          y: event.y ?? 0,
          pos,
          selectionSize: menu.selectionSize,
          labels: menu.items.map((item) => item.label),
          deleteLabel: menu.deleteItem?.label ?? null,
        });
        break;
      }
      case 'keydown': {
        if (!state.open) {
          push({ type: 'keydown', key: event.key, ok: false, reason: 'menu_closed', cursor: state.cursor });
          break;
        }
        if (event.key === 'Escape' || event.key === 'esc') {
          state.open = false;
          state.closedReason = 'esc';
          push({ type: 'keydown', key: event.key, closed: true, reason: 'esc', cursor: state.cursor });
          break;
        }
        const direction = event.key === 'ArrowUp' || event.key === 'up' ? -1 : 1;
        const result = move(list, state.cursor, direction);
        state.cursor = result.index;
        const current = result.index >= 0 ? list[result.index] : null;
        push({
          type: 'keydown',
          key: event.key,
          cursor: result.index,
          label: current?.label ?? null,
          navigable: result.index >= 0,
        });
        break;
      }
      case 'document-click': {
        if (!state.open) {
          push({ type: 'document-click', target: event.target ?? 'outside', ok: false, reason: 'menu_closed' });
          break;
        }
        const target = event.target ?? 'outside';
        const inside = event.inside ?? (target === 'menu' || target === 'inside'
          || (typeof target === 'string' && target.startsWith('item:')));
        if (!inside) {
          state.open = false;
          state.closedReason = 'outside';
          state.pendingConfirm = null;
          push({ type: 'document-click', target, phase: 'capture', inside: false, closed: true, reason: 'outside' });
        } else {
          push({ type: 'document-click', target, phase: 'capture', inside: true, closed: false });
        }
        break;
      }
      case 'item-click': {
        if (!state.open) {
          push({ type: 'item-click', ok: false, reason: 'menu_closed' });
          break;
        }
        const index = resolveItemIndex(list, event);
        const item = list[index];
        if (item == null) {
          push({ type: 'item-click', ok: false, reason: 'unknown_item', ref: event.index ?? event.id ?? event.label ?? null });
          break;
        }
        if (!isNavigableItem(item)) {
          push({
            type: 'item-click', index, id: item.id ?? null, label: item.label ?? null,
            ok: false, reason: isHiddenItem(item) ? 'hidden' : 'disabled',
          });
          break;
        }
        if (isDeleteEntry(item)) {
          const spec = deleteConfirmSpec(state.context);
          state.pendingConfirm = spec;
          state.lastAction = { kind: 'request-delete', index, id: item.id ?? 'delete', count: spec.count };
          push({
            type: 'item-click', index, id: item.id ?? 'delete', ok: true,
            action: 'request-delete', count: spec.count,
            confirmLabel: spec.confirm.label, needsConfirm: true,
          });
        } else {
          state.lastAction = { kind: 'action', index, id: item.id ?? null, label: item.label ?? null };
          push({
            type: 'item-click', index, id: item.id ?? null, label: item.label ?? null,
            ok: true, executed: item.action ?? item.id ?? index,
          });
        }
        break;
      }
      case 'confirm': {
        if (!state.pendingConfirm) {
          push({ type: 'confirm', accepted: !!event.accepted, ok: false, reason: 'no_pending_confirm' });
          break;
        }
        const spec = state.pendingConfirm;
        if (!event.accepted) {
          state.pendingConfirm = null;
          push({ type: 'confirm', ok: true, accepted: false, reason: 'cancelled', count: spec.count });
          break;
        }
        const result = executeDelete({
          confirmed: true,
          count: spec.count,
          selectionIds: state.context.selectionIds,
          log: deleteLog,
        });
        state.deleted = state.context.selectionIds.length > 0
          ? [...state.context.selectionIds]
          : Array.from({ length: spec.count }, (_, i) => i);
        state.pendingConfirm = null;
        state.open = false;
        state.closedReason = 'confirmed';
        push({ type: 'confirm', ok: true, accepted: true, reason: result.reason, deleted: result.deleted, count: spec.count });
        break;
      }
      case 'close': {
        const reason = event.reason ?? 'outside';
        const verdict = close(reason);
        if (verdict.closed) {
          state.open = false;
          state.closedReason = reason;
          state.pendingConfirm = null;
        }
        push({ type: 'close', reason, closed: verdict.closed });
        break;
      }
      default:
        push({ type: event.type ?? 'unknown', ok: false, reason: 'unknown_event' });
    }
  }

  return {
    trace,
    final: {
      open: state.open,
      pos: state.pos,
      cursor: state.cursor,
      context: { ...state.context, selectionIds: [...state.context.selectionIds] },
      selectionSize: state.context.selectionSize,
      deleteLabel: state.menu?.deleteItem?.label ?? null,
      pendingConfirm: state.pendingConfirm ? { ...state.pendingConfirm } : null,
      lastAction: state.lastAction ? { ...state.lastAction } : null,
      deleted: [...state.deleted],
      closedReason: state.closedReason,
      deleteLog: [...deleteLog],
    },
  };
}

// ---- 8. 量化：隐藏禁用项 vs 置灰禁用项 的误点率与可用性 ----

// 确定性伪随机：仿真结果必须可复现，重跑同一种子得到同一份指标。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const STRATEGIES = Object.freeze({
  GRAY: 'gray', // 禁用项置灰、保留行位（修复后的做法）
  HIDE: 'hide-disabled', // 禁用项直接隐藏（事故里的旧做法）
});

// 单次记忆点击的落点判定。rememberedRow 是用户记住的目标行号（1-based，
// 删除在稳定布局里是第五行）；jitter 是本次瞄准的行偏移（-1/0/+1）。
export function evaluateClick(list, strategy, {
  rememberedRow = 5,
  jitter = 0,
  targetId = 'delete',
} = {}) {
  const rows = layoutRows(list, strategy);
  const aimRow = rememberedRow + jitter;
  const row = aimRow >= 1 && aimRow <= rows.length ? rows[aimRow - 1] : null;
  if (!row) {
    return { outcome: 'miss', aimRow, rowCount: rows.length, originalIndex: null, rowId: null };
  }
  if (row.grayed || row.disabled) {
    return { outcome: 'blocked', aimRow, rowCount: rows.length, originalIndex: row.originalIndex, rowId: row.id };
  }
  if (row.id === targetId) {
    return { outcome: 'hit', aimRow, rowCount: rows.length, originalIndex: row.originalIndex, rowId: row.id };
  }
  return {
    outcome: row.danger ? 'misdelete' : 'misclick',
    aimRow,
    rowCount: rows.length,
    originalIndex: row.originalIndex,
    rowId: row.id,
    label: row.label ?? null,
  };
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function summarizeCounts(counts, trials) {
  const hit = counts.hit / trials;
  const plainMisclick = counts.misclick / trials;
  const misdelete = counts.misdelete / trials;
  const blocked = counts.blocked / trials;
  const miss = counts.miss / trials;
  const wrong = plainMisclick + misdelete;
  // 可用性口径：一次按记忆位置的点击有三类结局 —— 命中目标；落到置灰项 /
  // 行外（无副作用、用户可以修正重试）；触发错误项（误点，任务失败）。
  // usability = 命中概率 /（命中概率 + 误点概率），即排除可恢复的安全落空后，
  // 用户最终做对的比例；correctionPerClick 是每次点击平均要补的修正次数。
  const terminal = hit + wrong;
  return {
    trials,
    hitRate: round4(hit),
    misclickRate: round4(wrong), // 所有误触错误项（含误触危险项）
    plainMisclickRate: round4(plainMisclick),
    misdeleteRate: round4(misdelete),
    blockedRate: round4(blocked),
    missRate: round4(miss),
    inertRate: round4(blocked + miss),
    usability: terminal > 0 ? round4(hit / terminal) : 0,
    correctionPerClick: round4(blocked + miss),
  };
}

// 配对仿真：每一轮先生成同一份菜单上下文（随机禁用子集 + 同一次瞄准抖动），
// 再分别用两种布局评估，保证差异只来自策略本身。
export function compareStrategies(options = {}) {
  const {
    items = DEFAULT_ITEMS,
    trials = METRICS.simTrials,
    seed = METRICS.simSeed,
    disableProbability = 0.35,
    jitter = { minus: 0.08, stay: 0.84, plus: 0.08 },
    rememberedRow = 5,
    targetId = 'delete',
  } = options;

  const blankCounts = () => ({ hit: 0, misclick: 0, misdelete: 0, blocked: 0, miss: 0 });
  const counts = { [STRATEGIES.GRAY]: blankCounts(), [STRATEGIES.HIDE]: blankCounts() };
  // 零瞄准抖动的「纯记忆」口径：用户精确点在自己记住的第五行，
  // 这时差异只来自布局错位，把运动噪声和策略效应分开。
  const exactCounts = { [STRATEGIES.GRAY]: blankCounts(), [STRATEGIES.HIDE]: blankCounts() };

  for (let trial = 0; trial < trials; trial += 1) {
    // 每轮一个派生种子：主种子不变时，轮次配置逐轮确定。
    const rng = mulberry32((seed + Math.imul(trial + 1, 0x9E3779B1)) >>> 0);
    const scenario = items.map((item) => ({ ...item }));
    for (const item of scenario) {
      if (item.id === targetId) {
        item.disabled = false; // 场景是多选后右键删除：删除动作可用
        continue;
      }
      item.disabled = rng() < disableProbability;
    }
    const roll = rng();
    const j = roll < jitter.minus ? -1 : roll < jitter.minus + jitter.stay ? 0 : 1;

    for (const strategy of [STRATEGIES.GRAY, STRATEGIES.HIDE]) {
      const result = evaluateClick(scenario, strategy, { rememberedRow, jitter: j, targetId });
      counts[strategy][result.outcome] += 1;
      const exact = evaluateClick(scenario, strategy, { rememberedRow, jitter: 0, targetId });
      exactCounts[strategy][exact.outcome] += 1;
    }
  }

  const gray = summarizeCounts(counts[STRATEGIES.GRAY], trials);
  const hide = summarizeCounts(counts[STRATEGIES.HIDE], trials);
  const exactGray = summarizeCounts(exactCounts[STRATEGIES.GRAY], trials);
  const exactHide = summarizeCounts(exactCounts[STRATEGIES.HIDE], trials);
  return {
    seed,
    trials,
    params: { disableProbability, jitter, rememberedRow, targetId, itemCount: items.length },
    strategies: {
      [STRATEGIES.GRAY]: gray,
      [STRATEGIES.HIDE]: hide,
    },
    exactMemory: {
      [STRATEGIES.GRAY]: exactGray,
      [STRATEGIES.HIDE]: exactHide,
    },
    delta: {
      misclickRateImprovement: round4(hide.misclickRate - gray.misclickRate),
      usabilityGain: round4(gray.usability - hide.usability),
      misdeleteRateReduction: round4(hide.misdeleteRate - gray.misdeleteRate),
      exactMisclickRateImprovement: round4(exactHide.misclickRate - exactGray.misclickRate),
    },
    conclusion: gray.misclickRate < hide.misclickRate && gray.usability > hide.usability
      ? '置灰保位在误点率与可用性两个口径上都优于隐藏禁用项'
      : '本次参数下两种策略没有分出优劣，请检查仿真参数',
  };
}

// 单策略仿真（不配对），便于探针只跑一种布局。
export function simulateStrategy(options = {}) {
  const { strategy = STRATEGIES.GRAY, trials = 20000, seed = 1, ...rest } = options;
  const report = compareStrategies({ ...rest, trials, seed });
  return { strategy, ...report.strategies[strategy] };
}
