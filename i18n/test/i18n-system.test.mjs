// i18n 系统自检：扫描器（15% 硬编码 / 漏检模型）、响应式热切换与开销公式、
// 本地化格式、布局适配（1.30 膨胀 / RTL 镜像 / 图标翻转）、两种实现对照选型、渲染确定性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  formatDate, formatNumber, formatPercent, localeConsistencyIssues,
  adaptButtonWidth, expansionFactor, meanWidthRatio,
  mirrorStyle, iconFlip, directionForLocale, auditButtons, summarizeAudit, layoutRules,
} from '../src/i18n.mjs';
import { scanProject, scanSourceText, tokenizeSource, maskComments, isUiText } from '../src/scan.mjs';
import { createI18nStore, switchCost, chooseUpdateStrategy, renderVars, simulateHotSwitch } from '../src/store.mjs';
import { compareImplementations, rankStrategies, pickImplementation } from '../src/compare.mjs';
import { bundles, buttonKeys } from '../fixtures/app/src/i18n/table.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureApp = join(here, '..', 'fixtures', 'app');
const ALL_LOCALES = ['zh-CN', 'en', 'de', 'fr', 'ar-SA'];
const VARS = { count: 5, page: 2, pages: 8, name: '文档', seconds: 30, version: '1.0.0' };
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} 与 ${b} 不相等`);

const report = scanProject(fixtureApp);

// ---------------------------------------------------------------------------
// 一、未翻译字符串扫描器
// ---------------------------------------------------------------------------

test('扫描夹具：硬编码比例正好是一成五（6 / (34 表词条 + 6 硬编码)）', () => {
  assert.equal(report.tableSites, 34);
  assert.equal(report.hardcodedCount, 6);
  assert.equal(report.dynamicCount, 6);
  near(report.formulas.hardcodedRatio, 0.15);
  assert.ok(Math.abs(report.formulas.hardcodedRatio - 0.15) / 0.15 <= 0.2, '结论误差不超过两成');
});

test('扫描出的 6 条硬编码与埋点逐条一致', () => {
  const texts = report.hardcoded.map((h) => h.text);
  for (const expected of ['欢迎使用迷你桌面', '删除后不可恢复', '确定要删除这篇文档吗？', '加载失败，请重试', '工具栏还在开发中', '新文档']) {
    assert.ok(texts.includes(expected), `缺少硬编码文案：${expected}`);
  }
  const xin = report.hardcoded.find((h) => h.text === '新文档');
  assert.ok(xin.file.endsWith('ui/toolbar.mjs') && xin.line === 18);
});

test('3 条硬编码其实翻译表里已有同文词条（重复抄录被标出）', () => {
  assert.equal(report.duplicateHardcoded.length, 3);
  const keys = report.duplicateHardcoded.map((h) => h.tableKey).sort();
  assert.deepEqual(keys, ['delete_warning', 'load_failed', 'welcome']);
});

test('动态站点：3 个模板插值 + 3 条加号拼接链，且不被计入硬编码', () => {
  const templates = report.dynamic.filter((d) => d.kind === 'template');
  const concats = report.dynamic.filter((d) => d.kind === 'concat');
  assert.equal(templates.length, 3);
  assert.equal(concats.length, 3);
  assert.ok(templates.some((d) => d.text.includes('共') && d.text.includes('条消息')));
  assert.ok(concats.some((d) => d.text.includes('已选')));
  // 拼接片段「已选 」「 项」不能出现在硬编码清单里
  assert.ok(!report.hardcoded.some((h) => h.text.includes('已选')));
  assert.ok(!report.hardcoded.some((h) => h.text === '版本 v'));
  // 漏检率模型 = 动态占比 6/46 ≈ 13.0%
  near(report.formulas.missRateEstimate, 6 / 46);
});

test('翻译调用交叉核对：调用键全部存在，未用键=22', () => {
  assert.deepEqual(report.missingKeys, []);
  assert.equal(report.translationCallCount, 12);
  assert.equal(report.unusedKeys.length, 22);
  for (const k of ['ok', 'save', 'delete_confirm', 'empty_list', 'loading']) {
    assert.ok(report.callKeys.includes(k));
  }
});

test('扫描结果确定性：同树扫两次，硬编码/动态清单完全一致', () => {
  const again = scanProject(fixtureApp);
  assert.deepEqual(again.hardcoded, report.hardcoded);
  assert.deepEqual(again.dynamic.map((d) => [d.file, d.line, d.kind, d.text]),
    report.dynamic.map((d) => [d.file, d.line, d.kind, d.text]));
  assert.deepEqual(again.formulas, report.formulas);
});

test('词法分析：转义、模板插值、代码态加号', () => {
  const src = "const a = 'hi\\n'; const b = `x${y}z`; const c = 1 + 2;";
  const { tokens, plusPositions } = tokenizeSource(src);
  const plain = tokens.find((t) => t.quote === "'");
  assert.equal(plain.value, 'hi\n');
  const tpl = tokens.find((t) => t.quote === '`');
  assert.equal(tpl.interpolated, 1);
  assert.equal(tpl.value, 'xz');
  assert.deepEqual(plusPositions, [src.indexOf('+')]);
});

test('注释里的中文、示例调用与加号不产生字符串/动态站点', () => {
  const r = scanSourceText("// 注释里的「确定」和 t('示例') 以及 拼接 + 符号\nconst x = '确定';\n", { file: 'x.mjs' });
  assert.equal(r.hardcoded.length, 1);
  assert.equal(r.hardcoded[0].text, '确定');
  assert.equal(r.dynamic.length, 0);
  assert.equal(r.translationCalls.length, 0);
  assert.ok(!maskComments("// t('x')").includes("t('x')"));
});

test('翻译表文件的词条值归类为 table，不算硬编码', () => {
  const r = scanSourceText("export const b = { 'zh-CN': { ok: '确定' }, en: { ok: 'OK' } };", { file: 'table.mjs' });
  assert.equal(r.counts.tableSites, 1);
  assert.equal(r.counts.translatedValues, 1);
  assert.equal(r.hardcoded.length, 0);
  assert.equal(r.tableLiterals.length, 2);
});

test('isUiText 只认真正的文案候选', () => {
  assert.equal(isUiText('确定'), true);
  assert.equal(isUiText('加载失败，请重试'), true);
  assert.equal(isUiText('Sign out'), true);
  assert.equal(isUiText('ok'), false);
  assert.equal(isUiText('OK'), false);
  assert.equal(isUiText('src/ui/toolbar.mjs'), false);
});

// ---------------------------------------------------------------------------
// 二、日期 / 数字本地化（反例：英文界面里的 2026年12月2日）
// ---------------------------------------------------------------------------

test('日期锚点：2026-12-02 在各语言下格式正确', () => {
  const d = new Date(2026, 11, 2);
  assert.equal(formatDate(d, 'zh-CN'), '2026年12月2日');
  assert.equal(formatDate(d, 'en'), 'December 2, 2026');
  assert.equal(formatDate(d, 'de'), '2. Dezember 2026');
  assert.equal(formatDate(d, 'fr'), '2 décembre 2026');
  assert.equal(formatDate(d, 'ar-SA', { calendar: 'gregory', numberingSystem: 'latn' }), '2 ديسمبر 2026');
});

test('数字与百分比分组/小数点跟着语言走', () => {
  assert.equal(formatNumber(1234567.5, 'de'), '1.234.567,5');
  assert.equal(formatNumber(1234567.5, 'en'), '1,234,567.5');
  assert.equal(formatPercent(0.15, 'zh-CN'), '15%');
});

test('半成品检测：英文界面出现中文日期标记要能报出来', () => {
  assert.equal(localeConsistencyIssues('2026年12月2日', 'en').length, 1);
  assert.equal(localeConsistencyIssues('December 2, 2026', 'en').length, 0);
  assert.equal(localeConsistencyIssues('2026年12月2日', 'zh-CN').length, 0);
});

// ---------------------------------------------------------------------------
// 三、布局适配：1.30 膨胀预算、旧规则截断、新规则零截断、RTL 镜像与图标翻转
// ---------------------------------------------------------------------------

test('宽度预算锚点：英文 = 中文设计宽 × 1.30', () => {
  assert.equal(expansionFactor('en'), 1.3);
  assert.equal(adaptButtonWidth(100, 'en'), 130);
  assert.equal(adaptButtonWidth(100, 'zh-CN'), 100);
  assert.equal(adaptButtonWidth(100, 'de'), 135);
  assert.equal(adaptButtonWidth(100, 'eo'), 100);
  assert.throws(() => adaptButtonWidth(-1, 'en'));
});

test('夹具 12 个按钮文案实测英/中宽度比落在 1.30 ± 两成内', () => {
  const r = meanWidthRatio(
    buttonKeys.map((k) => bundles['zh-CN'][k]),
    buttonKeys.map((k) => bundles.en[k]),
  );
  assert.ok(Math.abs(r - 1.3) / 1.3 <= 0.2, `实测膨胀比 ${r} 超出两成容差`);
  assert.ok(r > 1.2, `英文应明显长于中文，实测 ${r}`);
});

test('旧固定中文宽度规则：英文按钮大量截断；新自适应规则：零截断', () => {
  const items = buttonKeys.map((id) => ({ id, zh: bundles['zh-CN'][id], text: bundles.en[id] }));
  const oldRule = summarizeAudit(auditButtons(items, 'en', { rule: 'fixed-zh' }));
  const newRule = summarizeAudit(auditButtons(items, 'en', { rule: 'adaptive' }));
  assert.equal(oldRule.truncated, 7); // 事故复现：12 个按钮 7 个被裁
  assert.equal(newRule.truncated, 0);
  for (const row of newRule.rows) assert.equal(row.truncated, false);
});

test('阿拉伯语下新规则同样零截断，且方向为 rtl', () => {
  const items = buttonKeys.map((id) => ({ id, zh: bundles['zh-CN'][id], text: bundles['ar-SA'][id] }));
  const ar = summarizeAudit(auditButtons(items, 'ar-SA', { rule: 'adaptive' }));
  assert.equal(ar.truncated, 0);
  assert.equal(directionForLocale('ar-SA'), 'rtl');
  assert.equal(directionForLocale('en'), 'ltr');
});

test('RTL 镜像：对齐、flex 方向、物理边距全部翻转', () => {
  const mirrored = mirrorStyle({ textAlign: 'left', flexDirection: 'row', marginLeft: 12, paddingLeft: 8 }, 'ar-SA');
  assert.equal(mirrored.textAlign, 'right');
  assert.equal(mirrored.flexDirection, 'row-reverse');
  assert.equal(mirrored.marginRight, 12);
  assert.equal(mirrored.paddingRight, 8);
  assert.equal('marginLeft' in mirrored, false);
  const ltr = mirrorStyle({ textAlign: 'left', flexDirection: 'row', marginLeft: 12 }, 'en');
  assert.equal(ltr.textAlign, 'left');
  assert.equal(ltr.flexDirection, 'row');
  assert.equal(ltr.marginLeft, 12);
});

test('图标方向：方向性图标在 RTL 翻转，中性图标不翻', () => {
  assert.equal(iconFlip('back', 'ar-SA').flip, true);
  assert.equal(iconFlip('back', 'ar-SA').transform, 'scaleX(-1)');
  assert.equal(iconFlip('arrow-right', 'ar-SA').flip, true);
  assert.equal(iconFlip('chevron-left', 'en').flip, false);
  assert.equal(iconFlip('settings', 'ar-SA').flip, false);
  assert.equal(iconFlip('search', 'ar-SA').flip, false);
  const rules = layoutRules('ar-SA');
  assert.equal(rules.direction, 'rtl');
  assert.equal(rules.iconTransform.transform, 'scaleX(-1)');
  assert.equal(layoutRules('en').expansion, 1.3);
});

// ---------------------------------------------------------------------------
// 四、响应式 store 与热切换
// ---------------------------------------------------------------------------

function freshStore(locale = 'zh-CN') {
  return createI18nStore({ bundles, locale, supported: ALL_LOCALES });
}

test('取词与占位插值是纯函数', () => {
  const s = freshStore();
  assert.equal(s.t('ok'), '确定');
  assert.equal(s.t('total_count', { count: 5 }), '共 5 条');
  s.setLocale('en');
  assert.equal(s.t('total_count', { count: 5 }), '5 items');
  assert.equal(renderVars('Hi {name}', {}), 'Hi {name}');
  assert.equal(renderVars('Hi {name}', { name: 'Ada' }), 'Hi Ada');
});

test('未知语言按回退链取词，不抛错', () => {
  const s = createI18nStore({ bundles: { en: { hi: 'Hi' } }, locale: 'zh' });
  assert.equal(s.getLocale(), 'en');
  assert.equal(s.t('hi'), 'Hi');
});

test('热切换触发机制：setLocale 同步通知所有绑定，假节点即时更新', () => {
  const s = freshStore();
  const el1 = { textContent: '' };
  const el2 = { textContent: '' };
  const b1 = s.bind(el1, 'ok');
  const b2 = s.bind(el2, 'settings');
  assert.equal(el1.textContent, '确定');
  assert.equal(el2.textContent, '设置');
  const events = [];
  const unsub = s.subscribe((e) => events.push(e.locale));
  assert.equal(s.listenerCount(), 3);

  const result = s.setLocale('en');
  assert.equal(result.changed, true);
  assert.equal(result.refs, 3);
  assert.deepEqual(events, ['en']);
  assert.equal(el1.textContent, 'OK');
  assert.equal(el2.textContent, 'Settings');
  assert.equal(s.getRevision(), 1);

  // 相同语言 no-op：不广播、版本不变
  const again = s.setLocale('en');
  assert.equal(again.changed, false);
  assert.equal(s.getRevision(), 1);
  assert.deepEqual(events, ['en']);

  // detach 后该引用不再重渲染
  b1.detach();
  assert.equal(s.listenerCount(), 2);
  s.setLocale('zh-CN');
  assert.equal(el1.textContent, 'OK'); // 停在最后一次渲染的英文
  assert.equal(el2.textContent, '设置');
  unsub();
  b2.detach();
  assert.equal(s.listenerCount(), 0);
});

test('函数型目标也能绑定（框架无关的渲染回调）', () => {
  const s = freshStore('en');
  const seen = [];
  const binding = s.bind((text) => seen.push(text), 'help');
  assert.deepEqual(seen, ['Help']);
  s.setLocale('ar-SA');
  assert.deepEqual(seen, ['Help', 'مساعدة']);
  binding.detach();
});

test('切换开销公式 T_switch = N_refs × t_render', () => {
  assert.equal(switchCost({ refs: 120, perRenderMs: 0.05 }), 6);
  assert.equal(switchCost({ refs: 0, perRenderMs: 1 }), 0);
  assert.throws(() => switchCost({ refs: -1, perRenderMs: 1 }));
  assert.throws(() => switchCost({ refs: 1.5, perRenderMs: 1 }));
  assert.throws(() => switchCost({ refs: 1, perRenderMs: -0.1 }));
});

test('simulateHotSwitch 恰好渲染 N 次并给出实测/公式耗时', () => {
  const calls = [];
  const res = simulateHotSwitch({ refs: 10, renderOne: (i) => calls.push(i) });
  assert.equal(calls.length, 10);
  assert.ok(res.measuredMs >= 0);
  assert.ok(Math.abs(res.formulaMs - res.measuredMs) < 1e-9);
});

test('确定性：同一文案渲染两次相同；两套独立 store 全量快照逐条一致', () => {
  const s = freshStore('en');
  assert.equal(s.t('welcome'), s.t('welcome'));
  const snapshot = () => {
    const store = freshStore('zh-CN');
    const out = {};
    for (const loc of ALL_LOCALES) {
      store.setLocale(loc);
      out[loc] = keys34().map((k) => store.t(k, VARS));
    }
    return out;
  };
  const a = JSON.stringify(snapshot());
  const b = JSON.stringify(snapshot());
  assert.equal(a, b);
});

function keys34() {
  return Object.keys(bundles['zh-CN']);
}

test('重启 vs 热切换按频率取舍：高频选热切换，低频选重启并带生效提示', () => {
  const high = chooseUpdateStrategy({ switchesPerDay: 20, days: 365, refs: 240, perRenderMs: 0.001 });
  assert.equal(high.strategy, 'hot');
  assert.ok(high.hotTotalMs < high.restartTotalMs);
  assert.ok(high.breakEvenSwitches > 0);

  const low = chooseUpdateStrategy({ switchesPerDay: 0.05, days: 30, refs: 240, perRenderMs: 0.001 });
  assert.equal(low.strategy, 'restart');
  assert.ok(low.restartNotice.includes('重启'));
});

// ---------------------------------------------------------------------------
// 五、运行时查表 vs 构建期独立产物
// ---------------------------------------------------------------------------

function modelComparison(overrides = {}) {
  return compareImplementations({
    locales: ['zh-CN', 'en'],
    keys: 10,
    avgBytesPerKeyByLocale: { 'zh-CN': 10, en: 20 },
    runtimeBytes: 1000,
    compiledRuntimeBytes: 200,
    reloadOverheadMs: 500,
    parseMsPerByte: 0,
    refs: 100,
    perRenderMs: 0.01,
    ...overrides,
  });
}

test('对照模型各算一次切换耗时与体积：A 切换快、B 单语产物小', () => {
  const c = modelComparison();
  assert.equal(c.runtime.loadBytes, 1000 + 10 * 10 + 10 * 20); // 全语言单包
  assert.equal(c.runtime.switchTimeMs, 1);                        // 100 × 0.01
  assert.equal(c.perLocale.loadBytes, 200 + 10 * 20);            // 最大单语产物(en)
  assert.equal(c.perLocale.switchTimeMs, 500 + 0 + 1);           // reload + 渲染
  assert.ok(c.rows[0].switchTimeMs < c.rows[1].switchTimeMs);
  assert.ok(c.rows[0].loadBytes > c.rows[1].loadBytes);
});

test('加权排序默认选 runtime-table；严格体积预算反转选 per-locale-build', () => {
  const c = modelComparison();
  const ranking = rankStrategies(c.rows);
  assert.equal(ranking[0].id, 'runtime-table');
  const byTime = pickImplementation(c, { maxSwitchMs: 100, maxLoadBytes: 100000 });
  assert.equal(byTime.picked, 'runtime-table');
  const bySize = pickImplementation(c, { maxSwitchMs: 1000, maxLoadBytes: 500 });
  assert.equal(bySize.picked, 'per-locale-build');
  assert.throws(() => rankStrategies([]));
});

test('对照结果本身确定：同参数两次计算 deepEqual', () => {
  assert.deepEqual(modelComparison(), modelComparison());
});

test('真实夹具规模下排序与选型和 bench 结论一致', () => {
  const avg = {};
  for (const loc of ALL_LOCALES) {
    const vals = Object.keys(bundles['zh-CN']).map((k) => Buffer.byteLength(bundles[loc][k], 'utf8'));
    avg[loc] = vals.reduce((a, b) => a + b, 0) / vals.length;
  }
  const c = compareImplementations({
    locales: ALL_LOCALES, keys: 34, avgBytesPerKeyByLocale: avg,
    runtimeBytes: 3500, compiledRuntimeBytes: 900, reloadOverheadMs: 200,
    refs: 240, perRenderMs: 0.00035,
  });
  assert.equal(c.ranking[0].id, 'runtime-table');
  assert.equal(pickImplementation(c, { maxSwitchMs: 100, maxLoadBytes: 256 * 1024 }).picked, 'runtime-table');
  assert.equal(pickImplementation(c, { maxSwitchMs: 1000, maxLoadBytes: 4000 }).picked, 'per-locale-build');
});

// ---------------------------------------------------------------------------
// 六、夹具表完整性（bench 规模与确定性的基础）
// ---------------------------------------------------------------------------

test('翻译表 5 个语言块键集合一致，各 34 键', () => {
  const zhKeys = Object.keys(bundles['zh-CN']).sort();
  assert.equal(zhKeys.length, 34);
  for (const loc of ALL_LOCALES) {
    assert.deepEqual(Object.keys(bundles[loc]).sort(), zhKeys, `${loc} 键集合与 zh-CN 不一致`);
  }
});
