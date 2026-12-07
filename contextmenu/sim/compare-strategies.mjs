// 「隐藏禁用项」vs「禁用项置灰」两种做法的误点率 / 可用性仿真入口。
// 用法：node contextmenu/sim/compare-strategies.mjs
// 固定种子、固定轮数，结果同时打印到 stdout 并写入同目录 results.json。
// 这是脚本不是测试：文件名不含 .test.，node --test 不会收集它。

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { compareStrategies, METRICS } from '../src/contextmenu.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const report = compareStrategies({
  trials: METRICS.simTrials,
  seed: METRICS.simSeed,
});

const pct = (value) => `${(value * 100).toFixed(2)}%`;
const row = (name, s) => [
  name,
  pct(s.hitRate),
  pct(s.misclickRate),
  pct(s.misdeleteRate),
  pct(s.blockedRate),
  pct(s.inertRate),
  s.usability.toFixed(4),
  s.correctionPerClick.toFixed(4),
].join('\t');

console.log('contextmenu 项状态策略对比（配对仿真，同一份菜单上下文与瞄准抖动）');
console.log(`trials=${report.trials} seed=${report.seed} `
  + `disableProbability=${report.params.disableProbability} `
  + `jitter=${JSON.stringify(report.params.jitter)} `
  + `rememberedRow=${report.params.rememberedRow} itemCount=${report.params.itemCount}`);
console.log('策略\t首次命中率\t误点率\t其中误触危险项\t置灰落空率\t安全落空合计\t可用性\t平均修正点击');
console.log(row('置灰保位 gray', report.strategies.gray));
console.log(row('隐藏禁用 hide', report.strategies['hide-disabled']));
console.log('--- 纯记忆口径（jitter=0，精确点在记住的第五行，只看布局错位）---');
console.log('策略\t首次命中率\t误点率\t其中误触危险项\t置灰落空率\t安全落空合计\t可用性\t平均修正点击');
console.log(row('置灰保位 gray', report.exactMemory.gray));
console.log(row('隐藏禁用 hide', report.exactMemory['hide-disabled']));
console.log('---');
console.log(`误点率下降（hide - gray，含瞄准抖动）: ${pct(report.delta.misclickRateImprovement)}`);
console.log(`纯记忆口径误点率下降: ${pct(report.delta.exactMisclickRateImprovement)}`);
console.log(`可用性提升（gray - hide）: ${(report.delta.usabilityGain * 100).toFixed(2)} 个百分点`);
console.log(`误触危险项率下降: ${pct(report.delta.misdeleteRateReduction)}`);
console.log(`结论: ${report.conclusion}`);

writeFileSync(path.join(here, 'results.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`\n结果已写入 ${path.join(here, 'results.json')}`);
