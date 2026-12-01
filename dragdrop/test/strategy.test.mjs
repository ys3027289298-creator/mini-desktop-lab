import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IMPLEMENTATIONS, rank, chooseImplementation, routeDrag } from '../src/strategy.mjs';

test('三种实现都给了成功率与实现量的区间和中值', () => {
  for (const impl of IMPLEMENTATIONS) {
    for (const k of ['crossWindowSuccess', 'effortDevDays']) {
      const m = impl[k];
      assert.ok(m.low <= m.mid && m.mid <= m.high, `${impl.key}.${k} 区间应包住中值`);
      assert.ok(m.midpoint20[0] >= m.low && m.midpoint20[1] <= m.high, `${impl.key}.${k} ±20% 带应落在工程区间内`);
    }
  }
});

test('网页转发与两个系统级方案的成功率区间不交叠：淘汰结论有结构性保障', () => {
  const wf = IMPLEMENTATIONS.find((x) => x.key === 'web-forward');
  for (const k of ['native', 'hybrid']) {
    const other = IMPLEMENTATIONS.find((x) => x.key === k);
    assert.ok(wf.crossWindowSuccess.high < other.crossWindowSuccess.low, `web-forward 与 ${k} 区间不应交叠`);
  }
});

test('native 与 hybrid 区间交叠：二者走同一 OS 路径，成功率接近是事实', () => {
  const n = IMPLEMENTATIONS.find((x) => x.key === 'native');
  const h = IMPLEMENTATIONS.find((x) => x.key === 'hybrid');
  assert.ok(n.crossWindowSuccess.low < h.crossWindowSuccess.high);
  assert.ok(Math.abs(n.crossWindowSuccess.mid - h.crossWindowSuccess.mid) / h.crossWindowSuccess.mid < 0.2);
});

test('排序：成功率降序，同成功率实现量升序', () => {
  const r = rank([
    { key: 'a', crossWindowSuccess: { mid: 0.5 }, effortDevDays: { mid: 10 } },
    { key: 'b', crossWindowSuccess: { mid: 0.9 }, effortDevDays: { mid: 20 } },
    { key: 'c', crossWindowSuccess: { mid: 0.9 }, effortDevDays: { mid: 8 } },
  ]).map((x) => x.key);
  assert.deepEqual(r, ['c', 'b', 'a']);
});

test('选中混合方案', () => {
  assert.equal(chooseImplementation().key, 'hybrid');
});

test('±20% 独立扰动 1000 次：网页转发永不上位，胜者始终在系统级两方案中', () => {
  const perturb = (v) => v * (1 + (Math.random() * 0.4 - 0.2));
  let nativeWins = 0;
  let hybridWins = 0;
  for (let i = 0; i < 1000; i++) {
    const jittered = IMPLEMENTATIONS.map((x) => ({
      ...x,
      crossWindowSuccess: { mid: Math.min(1, perturb(x.crossWindowSuccess.mid)) },
      effortDevDays: { mid: perturb(x.effortDevDays.mid) },
    }));
    const winner = rank(jittered)[0];
    assert.notEqual(winner.key, 'web-forward'); // 稳健淘汰
    assert.ok(winner.key === 'hybrid' || winner.key === 'native');
    if (winner.key === 'native') nativeWins++;
    else hybridWins++;
  }
  // 两者都会胜出 → 证明它们的先后在 ±20% 内不可分辨，必须用窗口内保真度这类额外维度破平局
  assert.ok(nativeWins > 0 && hybridWins > 0, `native=${nativeWins} hybrid=${hybridWins}`);
});

test('运行时路由：窗口内网页接口，跨窗口/外部目标系统级', () => {
  assert.equal(routeDrag({ sameWindow: true, targetExternal: false }).path, 'web-dnd');
  assert.equal(routeDrag({ sameWindow: false, targetExternal: false }).path, 'native-start-drag');
  assert.equal(routeDrag({ sameWindow: false, targetExternal: true }).path, 'native-start-drag');
  assert.equal(routeDrag({ sameWindow: true, targetExternal: true }).path, 'native-start-drag');
});
