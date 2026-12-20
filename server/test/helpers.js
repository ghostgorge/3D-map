/** 测试公用：仓库目标、登录、等待 */
import { createMemoryRepo } from '../src/repo/memory.js'
import { createPostgresRepo } from '../src/repo/postgres.js'

export const TOKEN = 'test-token'
export const ingest = { authorization: `Bearer ${TOKEN}` }
export const PASSWORD = 'Demo1234'

export const baseConfig = {
  ingestToken: TOKEN,
  simulate: false,
  snapshotEvents: 50,
  corsOrigin: '',
  statsIntervalMs: 0,
  jwtSecret: 'test-secret-0123456789',
  sessionHours: 12,
  demoUsers: true,
  publicRead: false,
  cookieSecure: 'auto',
  auditRetainDays: 180,
}

/** 默认只跑内存仓库；设置 TEST_DATABASE_URL 时再对 PostgreSQL 跑一遍 */
export function targets() {
  const list = [['memory', () => createMemoryRepo()]]
  if (process.env.TEST_DATABASE_URL) {
    list.push(['postgres', () => createPostgresRepo({ connectionString: process.env.TEST_DATABASE_URL })])
  }
  return list
}

/** 登录，返回可直接放进 headers 的 { cookie } */
export async function login(app, username, password = PASSWORD) {
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } })
  if (r.statusCode !== 200) throw new Error(`login ${username}: ${r.statusCode} ${r.body}`)
  return { cookie: cookieOf(r) }
}

export function cookieOf(res) {
  const c = res.cookies.find((x) => x.name === 'city_session')
  return c ? `city_session=${c.value}` : ''
}

export async function waitFor(fn, ms = 3000) {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}
