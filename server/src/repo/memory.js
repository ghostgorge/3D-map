/**
 * 内存仓库：不设 DATABASE_URL 时使用。用于本地开发、演示和自动化测试。
 * 接口与 postgres.js 完全一致。
 */
import { seedSnapshot } from '../../../src/data/seed.js'
import { alarmStats, isActive } from '../../../src/data/workflow.js'
import { COLLECTIONS, normalize } from '../collections.js'

const EVENT_RETAIN = 2000

export function createMemoryRepo({ seed = true } = {}) {
  let metrics = {}
  const cols = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]))

  function load(snap) {
    metrics = { ...snap.metrics }
    for (const c of COLLECTIONS) {
      cols[c].clear()
      for (const item of snap[c] ?? []) {
        const rec = normalize(c, item)
        cols[c].set(rec.id, rec)
      }
    }
  }

  return {
    kind: 'memory',

    async init({ reset = false } = {}) {
      if (seed || reset) load(seedSnapshot())
    },

    async close() {},

    async getMetrics() {
      return { ...metrics }
    },

    async patchMetrics(patch) {
      Object.assign(metrics, patch)
      return { ...metrics }
    },

    async list(col, { limit, level, status, since, active } = {}) {
      let items = [...cols[col].values()]
      if (col === 'events') {
        items.sort((a, b) => a.time.localeCompare(b.time))
        if (level) items = items.filter((e) => e.level === level)
        if (status) {
          const set = new Set(status.split(','))
          items = items.filter((e) => set.has(e.status))
        }
        if (active) items = items.filter(isActive)
        if (since) items = items.filter((e) => e.time > since)
        if (limit) items = items.slice(-limit)
      } else if (limit) {
        items = items.slice(0, limit)
      }
      return items
    },

    async get(col, id) {
      return cols[col].get(id) ?? null
    },

    async upsert(col, items) {
      const out = items.map((i) => normalize(col, i))
      for (const rec of out) cols[col].set(rec.id, rec)
      if (col === 'events' && cols.events.size > EVENT_RETAIN) {
        // 未办结的告警不清理
        const old = [...cols.events.values()].filter((e) => !isActive(e)).sort((a, b) => a.time.localeCompare(b.time))
        for (const e of old.slice(0, cols.events.size - EVENT_RETAIN)) cols.events.delete(e.id)
      }
      return out
    },

    async remove(col, ids) {
      return ids.filter((id) => cols[col].delete(id))
    },

    async alarmStats(now = Date.now()) {
      return alarmStats(cols.events.values(), now)
    },
  }
}
