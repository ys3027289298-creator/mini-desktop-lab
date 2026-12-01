import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptance, negotiate, buildOffer, DESKTOP_TARGET } from '../src/format-negotiation.mjs';

test('接受度：精确 > 类型通配 > 全通配 > 不接受', () => {
  assert.equal(acceptance('image/png', ['image/png']), 1);
  assert.equal(acceptance('image/png', ['image/*']), 0.8);
  assert.equal(acceptance('image/png', ['*/*']), 0.5);
  assert.equal(acceptance('image/png', ['text/plain']), 0);
});

test('目标全认识时选保真度最高的内部格式', () => {
  const pick = negotiate(buildOffer('image'), ['application/x-mini-desktop-item', 'image/png', 'image/jpeg', 'application/octet-stream', 'text/plain']);
  assert.equal(pick.mime, 'application/x-mini-desktop-item');
  assert.equal(pick.score, 1.0);
});

test('外部应用不认识内部格式，按接受度×保真度降级', () => {
  const pick = negotiate(buildOffer('image'), ['image/png', 'image/jpeg', 'text/plain']);
  assert.equal(pick.mime, 'image/png'); // 0.9*1 高于 jpeg 0.75*1
});

test('拖到系统桌面：只接受文件/路径，内部格式被剔除', () => {
  const pick = negotiate(buildOffer('file'), DESKTOP_TARGET);
  assert.ok(['application/octet-stream', 'text/uri-list'].includes(pick.mime));
  assert.notEqual(pick.mime, 'application/x-mini-desktop-item');
  assert.equal(pick.acceptance, 1);
});

test('目标什么都不接受时返回 null，由调用方走兜底', () => {
  assert.equal(negotiate(buildOffer('text'), ['video/mp4']), null);
});

test('保真度高但没人接受的格式得 0 分，不会被选中', () => {
  const pick = negotiate([{ mime: 'application/x-mini-desktop-item', fidelity: 1 }, { mime: 'text/plain', fidelity: 0.3 }], ['text/plain']);
  assert.equal(pick.mime, 'text/plain');
});

test('同一次拖拽重放两次给出同样的目标格式（确定性）', () => {
  const offer = buildOffer('image');
  const target = ['image/jpeg', 'image/png', 'text/plain', '*/*'];
  const first = negotiate(offer, target);
  for (let i = 0; i < 50; i++) {
    assert.deepEqual(negotiate(offer, target), first);
  }
});

test('平局按格式名字典序、再按声明顺序，结果稳定', () => {
  const offer = [
    { mime: 'text/b', fidelity: 0.5 },
    { mime: 'text/a', fidelity: 0.5 },
    { mime: 'text/c', fidelity: 0.5 },
  ];
  const p1 = negotiate(offer, ['*/*']);
  const p2 = negotiate([...offer].reverse(), ['*/*']); // 声明顺序不同
  assert.equal(p1.mime, 'text/a'); // 字典序先于声明顺序
  assert.equal(p2.mime, 'text/a');
});

test('buildOffer 按保真度降序声明且包含多级降级格式', () => {
  const offer = buildOffer('text');
  const fids = offer.map((f) => f.fidelity);
  assert.deepEqual(fids, [...fids].sort((a, b) => b - a));
  assert.ok(offer.some((f) => f.mime === 'text/plain'));
  assert.ok(offer.some((f) => f.mime.startsWith('application/x-')));
});

test('可关闭内部格式以模拟纯外部拖拽', () => {
  const offer = buildOffer('image', { includeInternal: false });
  assert.ok(offer.every((f) => !f.mime.startsWith('application/x-')));
});
