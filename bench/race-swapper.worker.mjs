// TOCTOU 竞态压测的攻击者线程：在 target 路径名上高速交替替换
//   状态 A：target 是指向 root 内正常文件的普通文件（硬链接 stage）
//   状态 B：target 是指向 root 外 secret 文件的符号链接
// 全部替换用 rename(2) 原子完成，观察者不会看到「路径不存在」的中间态。
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';

const { target, goodStage, linkStage, goodSource, secretPath, durationMs } = workerData;
const deadline = Date.now() + durationMs;
let toggles = 0;

while (Date.now() < deadline) {
  // 切到「正常文件」状态：准备好普通文件 stage，再原子改名覆盖 target。
  try {
    fs.linkSync(goodSource, goodStage);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  fs.renameSync(goodStage, target);
  toggles += 1;

  // 切到「软链逃逸」状态：准备好指向 root 外 secret 的符号链接 stage，再原子改名。
  try {
    fs.rmSync(linkStage, { force: true });
  } catch {
    /* ignore */
  }
  fs.symlinkSync(secretPath, linkStage);
  fs.renameSync(linkStage, target);
  toggles += 1;
}

parentPort.postMessage({ toggles });
