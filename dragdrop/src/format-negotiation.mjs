// 格式协商：源端一次拖拽同时提供多种格式，目标从自己认识的格式里挑。
// 每个格式的优先级分数 = 目标接受度 a(0~1) × 信息保真度 f(0~1)；
// 保真度再高、目标不接受（a=0）也是 0 分，直接剔除。
// 选择必须确定：同一次拖拽重放，排序结果逐字节一致（无随机、无时间依赖，
// 平局按格式名字典序、再按源端声明顺序兜底）。

// 目标接受度：精确匹配 1，类型段通配（image/*）0.8，全通配（*/*）0.5，不接受 0
export function acceptance(format, targetAccepts) {
  if (targetAccepts.includes(format)) return 1;
  const [type] = format.split('/');
  if (targetAccepts.includes(`${type}/*`)) return 0.8;
  if (targetAccepts.includes('*/*')) return 0.5;
  return 0;
}

// 选出目标接受的最高分格式；全部不接受返回 null（调用方据此走兜底/拒绝）
export function negotiate(offer, targetAccepts) {
  const scored = offer
    .map((fmt, index) => {
      const a = acceptance(fmt.mime, targetAccepts);
      return { ...fmt, index, acceptance: a, score: a * fmt.fidelity };
    })
    .filter((x) => x.acceptance > 0)
    .sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score; // 分数降序
      if (y.acceptance !== x.acceptance) return y.acceptance - x.acceptance; // 接受度降序
      const c = x.mime.localeCompare(y.mime); // 格式名升序
      if (c !== 0) return c;
      return x.index - y.index; // 源端声明顺序兜底
    });
  return scored[0] ? { mime: scored[0].mime, score: scored[0].score, acceptance: scored[0].acceptance, fidelity: scored[0].fidelity } : null;
}

// 构造一次拖拽的多格式清单（按保真度从高到低声明，顺序本身也是稳定兜底）
export function buildOffer(kind, { includeInternal = true } = {}) {
  const offers = {
    image: [
      { mime: 'application/x-mini-desktop-item', fidelity: 1.0 }, // 内部格式：保真最高，外部应用不认识
      { mime: 'image/png', fidelity: 0.9 },
      { mime: 'image/jpeg', fidelity: 0.75 },
      { mime: 'application/octet-stream', fidelity: 0.6 }, // 退化为文件
      { mime: 'text/plain', fidelity: 0.3 }, // 再退化为纯文本
    ],
    text: [
      { mime: 'application/x-mini-desktop-item', fidelity: 1.0 },
      { mime: 'text/html', fidelity: 0.85 },
      { mime: 'text/plain', fidelity: 0.7 },
      { mime: 'application/octet-stream', fidelity: 0.5 },
    ],
    file: [
      { mime: 'application/x-mini-desktop-item', fidelity: 1.0 },
      { mime: 'application/octet-stream', fidelity: 0.6 },
      { mime: 'text/uri-list', fidelity: 0.55 }, // 文件路径列表
      { mime: 'text/plain', fidelity: 0.3 },
    ],
  };
  const list = offers[kind] ?? offers.file;
  return includeInternal ? list : list.filter((f) => !f.mime.startsWith('application/x-'));
}

// 系统桌面只认文件/路径，不认内部 MIME——用该目标画像验证降级路径
export const DESKTOP_TARGET = ['application/octet-stream', 'text/uri-list', 'text/plain'];
