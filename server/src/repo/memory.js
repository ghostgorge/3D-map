/**
 * 内存仓库：不设 DATABASE_URL 时使用。用于本地开发、演示和自动化测试。
 * 接口与 postgres.js 完全一致。
 */
import { seedSnapshot } from '../../../src/data/seed.js'
import { alarmStats, isActive } from '../../../src/data/workflow.js'
import { COLLECTIONS, normalize } from '../collections.js'

const EVENT_RETAIN = 2000

const AUDIT_RETAIN = 50_000

export function createMemoryRepo({ seed = true } = {}) {
  let metrics = {}
  const cols = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]))
  const users = new Map()
  let audit = []
  let auditSeq = 0
  const config = new Map() // `${kind}:${id}` -> 覆盖项
  const files = new Map() // 附件 id -> { ...元数据, data: Buffer }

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
      if (reset) {
        users.clear()
        audit = []
        config.clear()
        files.clear()
      }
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

    /* ---------------- 用户 ---------------- */

    async countUsers() {
      return users.size
    },
    async listUsers() {
      return [...users.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((u) => ({ ...u }))
    },
    async getUser(id) {
      const u = users.get(id)
      return u ? { ...u } : null
    },
    async getUserByUsername(username) {
      const lower = username.toLowerCase()
      for (const u of users.values()) if (u.username.toLowerCase() === lower) return { ...u }
      return null
    },
    async createUser(u) {
      if (await this.getUserByUsername(u.username)) throw Object.assign(new Error('用户名已存在'), { code: 'conflict' })
      const rec = { tokenVersion: 0, disabled: false, mustChangePassword: false, lastLoginAt: null, ...u, createdAt: new Date().toISOString() }
      users.set(rec.id, rec)
      return { ...rec }
    },
    async updateUser(id, patch) {
      const u = users.get(id)
      if (!u) return null
      Object.assign(u, patch)
      return { ...u }
    },

    /* ---------------- 审计 ---------------- */

    async addAudit(entry) {
      audit.push({ id: ++auditSeq, at: new Date().toISOString(), ...entry })
      if (audit.length > AUDIT_RETAIN) audit = audit.slice(-AUDIT_RETAIN)
    },
    async listAudit({ limit = 100, beforeId, actorId, action, ok, since } = {}) {
      let items = audit
      if (beforeId) items = items.filter((a) => a.id < beforeId)
      if (actorId) items = items.filter((a) => a.actorId === actorId)
      if (action) items = items.filter((a) => a.action === action || a.action.startsWith(action + '.'))
      if (ok !== undefined) items = items.filter((a) => a.ok === ok)
      if (since) items = items.filter((a) => a.at >= since)
      return items.slice(-limit).reverse()
    },
    async purgeAudit(before) {
      const n = audit.length
      audit = audit.filter((a) => a.at >= before)
      return n - audit.length
    },

    /* ---------------- 站点配置（覆盖项，见 src/data/siteConfig.js） ---------------- */

    async listConfig() {
      return [...config.values()].map((c) => structuredClone(c))
    },
    async putConfig({ kind, id, data = {}, deleted = false, updatedBy = null }) {
      const rec = { kind, id, data, deleted, updatedBy, updatedAt: new Date().toISOString() }
      config.set(`${kind}:${id}`, rec)
      return structuredClone(rec)
    },
    async getConfig(kind, id) {
      const c = config.get(`${kind}:${id}`)
      return c ? structuredClone(c) : null
    },
    async deleteConfig(kind, id) {
      return config.delete(`${kind}:${id}`)
    },

    /* ---------------- 附件（阶段 7，见 src/data/patrol.js） ---------------- */

    async putAttachment({ id, mime, data, uploadedBy }) {
      if (!files.has(id)) files.set(id, { id, mime, size: data.length, data, eventId: null, uploadedBy, createdAt: new Date().toISOString() })
      const { data: _d, ...meta } = files.get(id)
      return meta
    },
    async getAttachment(id, { withData = false } = {}) {
      const f = files.get(id)
      if (!f) return null
      const { data, ...meta } = f
      return withData ? { ...meta, data } : meta
    },
    async linkAttachments(ids, eventId) {
      for (const id of ids) {
        const f = files.get(id)
        if (f && !f.eventId) f.eventId = eventId
      }
    },
    async purgeAttachments(before) {
      let n = 0
      for (const [id, f] of files) if (!f.eventId && f.createdAt < before) files.delete(id) && n++
      return n
    },
  }
}
