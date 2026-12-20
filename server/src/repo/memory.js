/**
 * 内存仓库：不设 DATABASE_URL 时使用。用于本地开发、演示和自动化测试。
 * 接口与 postgres.js 完全一致。
 */
import { countOpenAlarms, seedSnapshot } from '../../../src/data/seed.js'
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

    async list(col, { limit, level, status, since } = {}) {
      let items = [...cols[col].values()]
      if (col === 'events') {
        items.sort((a, b) => a.time.localeCompare(b.time))
        if (level) items = items.filter((e) => e.level === level)
        if (status) items = items.filter((e) => e.status === status)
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
        const sorted = [...cols.events.values()].sort((a, b) => a.time.localeCompare(b.time))
        for (const e of sorted.slice(0, cols.events.size - EVENT_RETAIN)) cols.events.delete(e.id)
      }
      return out
    },

    async remove(col, ids) {
      return ids.filter((id) => cols[col].delete(id))
    },

    async countOpenAlarms() {
      return countOpenAlarms(cols.events.values())
    },
  }
}
