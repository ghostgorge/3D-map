/**
 * 接口测试。默认跑内存仓库；设置 TEST_DATABASE_URL 时同一套用例再对 PostgreSQL 跑一遍。
 *   npm test
 *   TEST_DATABASE_URL=postgres://... npm test
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import WebSocket from 'ws'

import { buildApp } from '../src/app.js'
import { createMemoryRepo } from '../src/repo/memory.js'
import { createPostgresRepo } from '../src/repo/postgres.js'

const TOKEN = 'test-token'
const auth = { authorization: `Bearer ${TOKEN}` }
const config = { ingestToken: TOKEN, simulate: false, snapshotEvents: 50, corsOrigin: '' }

const targets = [['memory', () => createMemoryRepo()]]
if (process.env.TEST_DATABASE_URL) {
  targets.push(['postgres', () => createPostgresRepo({ connectionString: process.env.TEST_DATABASE_URL })])
}

for (const [name, makeRepo] of targets) {
  describe(`API (${name})`, () => {
    let app, repo, base

    before(async () => {
      repo = makeRepo()
      await repo.init({ reset: true })
      app = await buildApp({ repo, config, logger: false })
      await app.listen({ port: 0, host: '127.0.0.1' })
      base = `127.0.0.1:${app.server.address().port}`
    })
    after(async () => {
      await app.close()
      await repo.close()
    })

    const inject = (opts) => app.inject(opts)

    test('health', async () => {
      const r = await inject({ url: '/api/v1/health' })
      assert.equal(r.statusCode, 200)
      assert.equal(r.json().repo, name)
    })

    test('snapshot 包含全部集合，告警数与未关闭事件一致', async () => {
      const s = (await inject({ url: '/api/v1/snapshot' })).json()
      assert.equal(s.energy.length, 7)
      assert.equal(s.env.length, 7)
      assert.ok(s.cameras.length > 100)
      assert.equal(s.od.length, 9)
      const open = s.events.filter((e) => e.level !== 'info' && e.status === 'open').length
      assert.equal(s.metrics.alarms, open)
      // 读出时同时带场景坐标和经纬度
      assert.equal(s.energy[0].pos.length, 2)
      assert.equal(s.energy[0].lnglat.length, 2)
    })

    test('写接口需要令牌', async () => {
      const body = { items: [{ id: 'env-x', name: 'x', aqi: 1, pos: [0, 0] }] }
      assert.equal((await inject({ method: 'PUT', url: '/api/v1/env', payload: body })).statusCode, 401)
      const bad = { authorization: 'Bearer wrong-token' }
      assert.equal((await inject({ method: 'PUT', url: '/api/v1/env', payload: body, headers: bad })).statusCode, 401)
    })

    test('未配置令牌时写接口关闭', async () => {
      const r2 = makeRepo()
      await r2.init()
      const closed = await buildApp({ repo: r2, config: { ...config, ingestToken: '' }, logger: false })
      const r = await closed.inject({ method: 'PATCH', url: '/api/v1/metrics', payload: { aqi: 1 }, headers: auth })
      assert.equal(r.statusCode, 503)
      await closed.close()
      await r2.close()
    })

    test('校验：缺坐标、错误枚举被拒绝', async () => {
      let r = await inject({ method: 'PUT', url: '/api/v1/env', headers: auth, payload: { items: [{ id: 'e', name: 'x', aqi: 1 }] } })
      assert.equal(r.statusCode, 400)
      r = await inject({ method: 'PUT', url: '/api/v1/events', headers: auth, payload: { items: [{ id: 'e', level: 'fatal', text: 'x' }] } })
      assert.equal(r.statusCode, 400)
      r = await inject({ url: '/api/v1/nope' })
      assert.equal(r.statusCode, 400)
    })

    test('只给经纬度时服务端补齐场景坐标', async () => {
      const r = await inject({
        method: 'PUT',
        url: '/api/v1/env',
        headers: auth,
        // 光岳楼经纬度 = 场景原点
        payload: { items: [{ id: 'env-test', name: '测试站', aqi: 88, lnglat: [115.969858, 36.444224], vendor: 'acme' }] },
      })
      assert.equal(r.statusCode, 200)
      const got = (await inject({ url: '/api/v1/env/env-test' })).json()
      assert.deepEqual(got.pos, [0, 0])
      assert.equal(got.vendor, 'acme', '扩展字段原样保存')
    })

    test('推送事件后告警数自动重算并通过 WebSocket 广播', async () => {
      const ws = new WebSocket(`ws://${base}/api/v1/stream`)
      const msgs = []
      ws.on('message', (raw) => msgs.push(JSON.parse(raw)))
      await new Promise((ok) => ws.on('open', ok))
      await waitFor(() => msgs.some((m) => m.type === 'snapshot'))

      const before = (await inject({ url: '/api/v1/metrics' })).json().alarms
      await inject({
        method: 'PUT',
        url: '/api/v1/events',
        headers: auth,
        payload: { items: [{ id: 'ev-test-1', level: 'bad', text: '测试告警', lnglat: [115.97, 36.444] }] },
      })
      await waitFor(() => msgs.some((m) => m.type === 'metrics' && m.data.alarms === before + 1))
      const up = msgs.find((m) => m.type === 'upsert' && m.collection === 'events')
      assert.equal(up.items[0].status, 'open', '未给 status 的告警默认未关闭')

      // 关闭它，告警数回落
      await inject({
        method: 'PUT',
        url: '/api/v1/events',
        headers: auth,
        payload: { items: [{ id: 'ev-test-1', level: 'bad', text: '测试告警', status: 'closed' }] },
      })
      assert.equal((await inject({ url: '/api/v1/metrics' })).json().alarms, before)
      ws.close()
    })

    test('PATCH 部分更新只改传入字段', async () => {
      const r = await inject({
        method: 'PATCH',
        url: '/api/v1/cameras',
        headers: auth,
        payload: { items: [{ id: 'LC-0001', online: false }, { id: 'LC-NOPE', online: true }] },
      })
      assert.equal(r.statusCode, 200)
      assert.deepEqual(r.json().missing, ['LC-NOPE'])
      const cam = (await inject({ url: '/api/v1/cameras/LC-0001' })).json()
      assert.equal(cam.online, false)
      assert.ok(cam.road && cam.name && cam.pos, '其余字段保留')
      assert.equal((await inject({ url: '/api/v1/cameras/LC-NOPE' })).statusCode, 404, '不会凭空创建')

      // 只改经纬度时场景坐标跟着重算
      await inject({ method: 'PATCH', url: '/api/v1/energy', headers: auth, payload: { items: [{ id: 'energy-01', lnglat: [115.969858, 36.444224] }] } })
      assert.deepEqual((await inject({ url: '/api/v1/energy/energy-01' })).json().pos, [0, 0])
    })

    test('外部不能直接改写告警数', async () => {
      const before = (await inject({ url: '/api/v1/metrics' })).json()
      await inject({ method: 'PATCH', url: '/api/v1/metrics', headers: auth, payload: { alarms: 999, aqi: 77 } })
      const now = (await inject({ url: '/api/v1/metrics' })).json()
      assert.equal(now.alarms, before.alarms)
      assert.equal(now.aqi, 77)
    })

    test('事件过滤与删除', async () => {
      const open = (await inject({ url: '/api/v1/events?status=open&limit=500' })).json().items
      assert.ok(open.every((e) => e.status === 'open'))
      const times = open.map((e) => e.time)
      assert.deepEqual(times, [...times].sort(), '按时间升序')

      assert.equal((await inject({ method: 'DELETE', url: '/api/v1/env/env-test', headers: auth })).statusCode, 200)
      assert.equal((await inject({ url: '/api/v1/env/env-test' })).statusCode, 404)
      assert.equal((await inject({ method: 'DELETE', url: '/api/v1/env/env-test', headers: auth })).statusCode, 404)
    })
  })
}

async function waitFor(fn, ms = 3000) {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}
