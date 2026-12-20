/**
 * PostgreSQL / PostGIS 仓库。
 *
 * 表结构见 server/db/schema.sql：
 *   features        设施类集合（energy / env / cameras / od），一张表 + collection 列，
 *                   业务字段放 attrs(jsonb)，几何放 geom(PostGIS)
 *   events          事件，按时间查询，单独建表
 *   metrics_current 指标当前值
 *   metrics_history 指标历史，每个指标每分钟最多一条，供趋势图和报表使用
 * 另有 v_energy / v_env / v_cameras / v_od 视图，方便 QGIS、BI 工具直接读取。
 */
import { readFile } from 'node:fs/promises'
import pg from 'pg'

import { seedSnapshot } from '../../../src/data/seed.js'
import { COLLECTIONS, geometryOf, normalize } from '../collections.js'

const SCHEMA = new URL('../../db/schema.sql', import.meta.url)
const HISTORY_EVERY_MS = 60_000

const geoJson = (g) => (g ? JSON.stringify({ type: g[0], coordinates: g[1] }) : null)

export function createPostgresRepo({ connectionString, seed = true }) {
  const pool = new pg.Pool({ connectionString, max: 10 })
  let lastHistoryAt = 0

  async function tx(fn) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const r = await fn(client)
      await client.query('COMMIT')
      return r
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
    }
  }

  async function upsertWith(q, col, items) {
    const out = items.map((i) => normalize(col, i))
    for (const rec of out) {
      const { id, ...attrs } = rec
      const geom = geoJson(geometryOf(col, rec))
      if (col === 'events') {
        await q.query(
          `INSERT INTO events (id, time, level, status, source, text, dept, deadline, closed_at, attrs, geom)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ST_SetSRID(ST_GeomFromGeoJSON($11), 4326))
           ON CONFLICT (id) DO UPDATE SET time = EXCLUDED.time, level = EXCLUDED.level,
             status = EXCLUDED.status, source = EXCLUDED.source, text = EXCLUDED.text,
             dept = EXCLUDED.dept, deadline = EXCLUDED.deadline, closed_at = EXCLUDED.closed_at,
             attrs = EXCLUDED.attrs, geom = EXCLUDED.geom, updated_at = now()`,
          [id, rec.time, rec.level, rec.status, rec.source, rec.text, rec.dept ?? null, rec.deadline ?? null, rec.closedAt ?? null, attrs, geom],
        )
      } else {
        await q.query(
          `INSERT INTO features (collection, id, attrs, geom)
           VALUES ($1, $2, $3, ST_SetSRID(ST_GeomFromGeoJSON($4), 4326))
           ON CONFLICT (collection, id) DO UPDATE SET attrs = EXCLUDED.attrs,
             geom = EXCLUDED.geom, updated_at = now()`,
          [col, id, attrs, geom],
        )
      }
    }
    return out
  }

  async function writeMetrics(q, patch) {
    for (const [key, value] of Object.entries(patch)) {
      await q.query(
        `INSERT INTO metrics_current (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [key, value],
      )
    }
  }

  const rowToRecord = (r) => ({ id: r.id, ...r.attrs })

  return {
    kind: 'postgres',

    async init({ reset = false } = {}) {
      if (reset) {
        await pool.query('DROP TABLE IF EXISTS features, events, metrics_current, metrics_history CASCADE')
      }
      await pool.query(await readFile(SCHEMA, 'utf8'))
      const { rows } = await pool.query('SELECT count(*)::int AS n FROM metrics_current')
      if (seed && rows[0].n === 0) {
        const snap = seedSnapshot()
        await tx(async (q) => {
          await writeMetrics(q, snap.metrics)
          for (const c of COLLECTIONS) await upsertWith(q, c, snap[c])
        })
      }
    },

    async close() {
      await pool.end()
    },

    async getMetrics() {
      const { rows } = await pool.query('SELECT key, value FROM metrics_current')
      return Object.fromEntries(rows.map((r) => [r.key, r.value]))
    },

    async patchMetrics(patch) {
      await tx((q) => writeMetrics(q, patch))
      const now = Date.now()
      if (now - lastHistoryAt >= HISTORY_EVERY_MS) {
        lastHistoryAt = now
        await pool.query(
          `INSERT INTO metrics_history (ts, key, value)
           SELECT date_trunc('minute', now()), key, value FROM metrics_current
           ON CONFLICT (ts, key) DO UPDATE SET value = EXCLUDED.value`,
        )
      }
      return this.getMetrics()
    },

    async list(col, { limit, level, status, since, active } = {}) {
      if (col === 'events') {
        const where = []
        const args = []
        if (level) where.push(`level = $${args.push(level)}`)
        if (status) where.push(`status = ANY($${args.push(status.split(','))})`)
        if (active) where.push(`level <> 'info' AND status <> 'closed'`)
        if (since) where.push(`time > $${args.push(since)}`)
        const lim = limit ? `LIMIT $${args.push(limit)}` : ''
        const { rows } = await pool.query(
          `SELECT * FROM (
             SELECT id, attrs, time
             FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
             ORDER BY time DESC ${lim}
           ) t ORDER BY time ASC`,
          args,
        )
        return rows.map(rowToRecord)
      }
      const args = [col]
      const lim = limit ? `LIMIT $${args.push(limit)}` : ''
      const { rows } = await pool.query(
        `SELECT id, attrs FROM features WHERE collection = $1 ORDER BY id ${lim}`,
        args,
      )
      return rows.map(rowToRecord)
    },

    async get(col, id) {
      const { rows } =
        col === 'events'
          ? await pool.query('SELECT id, attrs FROM events WHERE id = $1', [id])
          : await pool.query('SELECT id, attrs FROM features WHERE collection = $1 AND id = $2', [col, id])
      return rows[0] ? rowToRecord(rows[0]) : null
    },

    async upsert(col, items) {
      return tx((q) => upsertWith(q, col, items))
    },

    async remove(col, ids) {
      const { rows } =
        col === 'events'
          ? await pool.query('DELETE FROM events WHERE id = ANY($1) RETURNING id', [ids])
          : await pool.query('DELETE FROM features WHERE collection = $1 AND id = ANY($2) RETURNING id', [col, ids])
      return rows.map((r) => r.id)
    },

    /** 与 workflow.js 的 alarmStats 口径一致 */
    async alarmStats(now = Date.now()) {
      const { rows } = await pool.query(
        `SELECT
           count(*) FILTER (WHERE status <> 'closed')::int AS alarms,
           count(*) FILTER (WHERE status <> 'closed' AND deadline < $1)::int AS overdue,
           count(*) FILTER (WHERE time >= $1::timestamptz - interval '24 hours')::int AS recent,
           count(*) FILTER (WHERE time >= $1::timestamptz - interval '24 hours' AND status = 'closed')::int AS recent_closed
         FROM events WHERE level <> 'info'`,
        [new Date(now).toISOString()],
      )
      const r = rows[0]
      const disposalRate = r.recent ? +((r.recent_closed / r.recent) * 100).toFixed(1) : 100
      return { alarms: r.alarms, overdue: r.overdue, disposalRate }
    },
  }
}

