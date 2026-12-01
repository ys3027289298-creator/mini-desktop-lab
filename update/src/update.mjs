
// 自动更新：版本比较、差分补丁、失败回滚、断点续传
export function canUpdate(current, latest, { allowPrerelease = false } = {}) {
  const p = /^(\d+)\.(\d+)\.(\d+)(?:-(\w+))?$/;
  const a = p.exec(current), b = p.exec(latest);
  if (!a || !b) return false;
  if (!allowPrerelease && b[4]) return false;
  for (let i = 1; i <= 3; i++) {
    const x = +a[i], y = +b[i];
    if (y > x) return true;
    if (y < x) return false;
  }
  return false;
}

// 差分补丁只对特定基础版本有效
export function pickPatch(current, patches) {
  return patches.find((p) => p.from === current) ?? null;
}

// 断点续传：已下载字节要校验连续性
export function nextChunk(downloaded, total, chunkSize) {
  if (downloaded < 0 || total < 0 || chunkSize <= 0) return null;
  if (downloaded >= total) return null;
  const end = Math.min(total, downloaded + chunkSize);
  return { from: downloaded, to: end };
}

const DAY_MS = 24 * 60 * 60 * 1000;

// 分批放量：首批 5%，观察后再逐步放大。比例变化不需要重新分组。
export const ROLLOUT_STAGES = [5, 25, 50, 100];

// 普通功能更新的强制生效期限：两周
export const FEATURE_GRACE_MS = 14 * DAY_MS;

// 灰度分桶：同一用户 + 同一版本稳定落在同一桶。
// 用版本做盐，保证同一次发布重放两次分组不变；不同版本会重新洗牌。
export function bucketOf(userId, { version = '', buckets = 10000 } = {}) {
  if (!Number.isInteger(buckets) || buckets <= 0) return null;
  const s = `${version}\u0000${userId ?? ''}`;
  // FNV-1a：纯整数运算，跨进程、跨机器结果一致
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % buckets;
}

// 是否落在本次发布的灰度比例内
export function inRollout(userId, { version = '', percent = 0, buckets = 10000 } = {}) {
  if (!Number.isFinite(percent) || percent <= 0) return false;
  if (percent >= 100) return true;
  const b = bucketOf(userId, { version, buckets });
  if (b === null) return false;
  return b < (percent / 100) * buckets;
}

// 灰度控制器：只负责“还没更新的用户里放多少”，撤回就是停止继续下发。
// 已经装了新版本的用户撤回不了，只能靠下一个修复版本。
export function createRollout({ version, stages = ROLLOUT_STAGES } = {}) {
  if (!version) throw new Error('rollout requires version');
  if (!Array.isArray(stages) || stages.length === 0) throw new Error('rollout requires stages');
  let index = 0;
  let state = 'active'; // active | paused | aborted
  return {
    get version() { return version; },
    get status() { return state; },
    get percent() {
      if (state === 'aborted') return 0;
      return stages[index];
    },
    offers(userId) {
      if (state === 'aborted') return false;
      return inRollout(userId, { version, percent: stages[index] });
    },
    // 放量到下一档；暂停或中止时不能放量
    advance() {
      if (state !== 'active') return null;
      if (index < stages.length - 1) index++;
      return stages[index];
    },
    // 暂停：停在当前比例，不再扩大影响面
    pause() {
      if (state !== 'active') return false;
      state = 'paused';
      return true;
    },
    resume() {
      if (state !== 'paused') return false;
      state = 'active';
      return true;
    },
    // 撤回：未更新的用户立即不再收到这次发布
    abort() {
      if (state === 'aborted') return false;
      state = 'aborted';
      index = 0;
      return true;
    },
  };
}

// 强制生效期限：普通更新两周；安全更新必须当天。
// 截止时间取本地当天 23:59:59.999，避免“当天”被解释成 24 小时窗口。
export function activationDeadline(installedAt, severity = 'normal') {
  if (!Number.isFinite(installedAt)) return null;
  if (severity === 'security') {
    const end = new Date(installedAt);
    end.setHours(23, 59, 59, 999);
    return end.getTime();
  }
  return installedAt + FEATURE_GRACE_MS;
}

// 静默更新 + 延迟生效：先下载安装，等下次启动才切到新版本。
// 在生效前可以撤回；生效后无法远程降级。
export function createDelivery({ version, severity = 'normal', autostart = false, now = () => Date.now() } = {}) {
  let state = 'idle'; // idle | pending | active | revoked
  let installedAt = null;
  let deadline = null;
  return {
    install() {
      if (state === 'pending') return { ok: false, reason: 'pending' };
      if (state === 'active') return { ok: false, reason: 'active' };
      if (state === 'revoked') return { ok: false, reason: 'revoked' };
      installedAt = now();
      deadline = activationDeadline(installedAt, severity);
      state = 'pending';
      return { ok: true, deadline };
    },
    // 用户下次启动：立即切到新版本
    launch() {
      if (state !== 'pending') return { activated: false, reason: state };
      state = 'active';
      return { activated: true, version };
    },
    // 撤回只对已下载、未生效的版本有效
    revoke() {
      if (state !== 'pending') return { revoked: false, reason: state };
      state = 'revoked';
      return { revoked: true, version };
    },
    // 到期检查：应用还在跑旧版本时，必须强制重启生效。
    // 自启用户同样适用，而且不能把希望寄托在“下次手动启动”上。
    due(nowTs = now()) {
      if (state !== 'pending') return false;
      return deadline !== null && nowTs >= deadline;
    },
    // 强制路径：返回 forced=true 时调用方要重启应用
    force(nowTs = now()) {
      if (state !== 'pending') return { forced: false, reason: state };
      if (!this.due(nowTs)) return { forced: false, reason: 'not_due', deadline };
      state = 'active';
      return { forced: true, version, restart: true };
    },
    status() { return state; },
    info() {
      return {
        version,
        severity,
        state,
        autostart,
        installedAt,
        deadline,
        // 自启用户很少手动启动，延迟生效可能等不到 launch 事件，
        // 这类用户直接走 deadline 到点的强制重启路径。
        strategy: autostart ? 'forced' : 'delayed',
      };
    },
  };
}

// 更新失败要能回到上一个可用版本
export function createUpdateState() {
  let current = null;
  let previous = null;
  return {
    install(version) { previous = current; current = version; return current; },
    rollback() {
      if (!previous) return null;
      current = previous; previous = null;
      return current;
    },
    get current() { return current; },
    get previous() { return previous; },
  };
}
