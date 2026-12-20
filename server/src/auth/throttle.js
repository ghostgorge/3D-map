/**
 * 登录失败限流（内存实现，单实例部署足够；多实例时需要换成 Redis 等共享存储）。
 *   同一 IP + 用户名：15 分钟内失败 5 次，锁 15 分钟
 *   同一用户名（不论 IP）：15 分钟内失败 10 次，锁 15 分钟 —— 防止换 IP 撞库
 */
const WINDOW = 15 * 60_000
const LOCK = 15 * 60_000
const RULES = [
  { key: (ip, u) => `ip:${ip}|${u}`, max: 5 },
  { key: (_ip, u) => `user:${u}`, max: 10 },
]

export function createThrottle({ now = Date.now } = {}) {
  const map = new Map()

  const prune = setInterval(() => {
    const t = now()
    for (const [k, v] of map) if (v.lockedUntil < t && t - v.first > WINDOW) map.delete(k)
  }, 60_000)
  prune.unref()

  const norm = (u) => String(u).toLowerCase()

  return {
    /** 返回剩余锁定毫秒数，未锁定返回 0 */
    lockedFor(ip, username) {
      const t = now()
      let ms = 0
      for (const r of RULES) {
        const v = map.get(r.key(ip, norm(username)))
        if (v && v.lockedUntil > t) ms = Math.max(ms, v.lockedUntil - t)
      }
      return ms
    },
    fail(ip, username) {
      const t = now()
      for (const r of RULES) {
        const k = r.key(ip, norm(username))
        let v = map.get(k)
        if (!v || t - v.first > WINDOW) v = { n: 0, first: t, lockedUntil: 0 }
        v.n++
        if (v.n >= r.max) v.lockedUntil = t + LOCK
        map.set(k, v)
      }
    },
    reset(ip, username) {
      for (const r of RULES) map.delete(r.key(ip, norm(username)))
    },
    close() {
      clearInterval(prune)
    },
  }
}
