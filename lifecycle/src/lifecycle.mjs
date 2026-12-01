
// 应用生命周期：按「窗口 / 托盘 / 后台任务」三类计数的引用计数。
//
// 粒度结论：计数单位是「类内的一个句柄/token」——
//   - 每打开一个窗口 retain('window')，关闭该窗口 release 对应 token；
//     主窗口关闭只是 W 减一，子窗口还在（W>0）时进程不退；
//   - 托盘存在期间持有一个常驻 tray token，只有托盘菜单「退出」
//     （或托盘销毁）才释放，所以托盘常驻的应用不会因关窗而退出；
//   - 每个后台任务（下载、同步、打印等）开始时 retain('task')，
//     结束/失败时 release。
//
// 退出条件由三类计数共同决定：三类都是独立的「不许退」否决项，
// 因此加权和 S = 1*W + 1*T + 1*B，S === 0 才退出。
// 权重不是拍的：退出条件是 (W===0) ∧ (T===0) ∧ (B===0)，
// 非负计数下任何正权重都等价，取单位权重即最细粒度。

export const CATEGORIES = Object.freeze(['window', 'tray', 'task'])

export class LifecycleError extends Error {}

let tokenSeq = 0

export function createLifecycle({ onExit, weights = { window: 1, tray: 1, task: 1 } } = {}) {
  const counts = { window: 0, tray: 0, task: 0 }
  // tokenId -> { id, category, released }
  const tokens = new Map()
  // zeroSignaled：当前「归零」状态是否已经通知过 onExit（沿触发，
  // 重新拿到引用后复位，下次归零可再次通知）
  let zeroSignaled = false
  // terminated：显式 quit() 后为真，此后禁止再 retain
  let terminated = false

  const wOf = (c) => weights[c] ?? 0

  // 加权存活分：0 当且仅当三类计数全为 0
  function score() {
    return CATEGORIES.reduce((sum, c) => sum + wOf(c) * counts[c], 0)
  }

  function evaluate() {
    if (score() === 0) {
      if (!zeroSignaled) {
        zeroSignaled = true
        // onExit 里通常调 app.quit()/process.exit；测试中可断言调用次数
        onExit?.()
      }
    } else {
      zeroSignaled = false
    }
  }

  // 取得一个引用 token；返回的 token 带 release()，也可显式 release(token)
  function retain(category, meta = null) {
    if (!CATEGORIES.includes(category)) {
      throw new LifecycleError(`unknown lifecycle category: ${category}`)
    }
    if (terminated) {
      throw new LifecycleError('lifecycle has been quit; cannot retain new token')
    }
    const id = `tok-${++tokenSeq}`
    const token = { id, category, meta, released: false }
    tokens.set(id, token)
    counts[category] += 1
    // 新引用使「归零」条件不再成立，复位沿标记
    zeroSignaled = false
    return token
  }

  function release(tokenOrId) {
    const id = typeof tokenOrId === 'string' ? tokenOrId : tokenOrId?.id
    const token = tokens.get(id)
    if (!token) throw new LifecycleError(`unknown lifecycle token: ${id}`)
    if (token.released) {
      // 重复释放是典型 bug（同一窗口 close 事件触发两次），显式报错
      throw new LifecycleError(`token already released: ${id} (${token.category})`)
    }
    token.released = true
    counts[token.category] -= 1
    tokens.delete(id)
    evaluate()
    return { released: true, category: token.category, remaining: counts[token.category] }
  }

  // 托盘菜单「退出」：释放全部引用并触发退出（幂等），此后不再接受新引用
  function quit() {
    terminated = true
    for (const token of [...tokens.values()]) {
      token.released = true
      counts[token.category] -= 1
      tokens.delete(token.id)
    }
    zeroSignaled = false
    evaluate()
    return { exited: true }
  }

  // 把多窗口管理器接到生命周期上：open 成功新建 → 加 window 引用；
  // close 删掉 key → 释放对应引用。返回包装后的 manager（同 key 去重语义不变）。
  function attachWindowManager(wm) {
    const keyToToken = new Map()
    return {
      open(key, factory) {
        const r = wm.open(key, factory)
        if (r.created) {
          const tok = retain('window', { key })
          keyToToken.set(key, tok)
        }
        return r
      },
      close(key) {
        const existed = wm.has(key)
        const ok = wm.close(key)
        const tok = keyToToken.get(key)
        if (tok) {
          release(tok)
          keyToToken.delete(key)
        }
        return ok && existed
      },
      has: (key) => wm.has(key),
      count: () => wm.count(),
    }
  }

  return {
    retain,
    release,
    quit,
    attachWindowManager,
    evaluate,
    score,
    counts: () => ({ ...counts }),
    total: () => CATEGORIES.reduce((n, c) => n + counts[c], 0),
    tokenCount: () => tokens.size,
    get exited() { return zeroSignaled },
    get exitFired() { return zeroSignaled },
  }
}
