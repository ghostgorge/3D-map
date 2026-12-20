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
const config = { ingestToken: TOKEN, simulate: false, snapshotEvents: 50, corsOrigin: '', statsIntervalMs: 0 }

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
      const active = s.events.filter((e) => e.level !== 'info' && e.status !== 'closed').length
      assert.equal(s.metrics.alarms, active)
      assert.ok(s.metrics.overdue >= 1, '种子数据里有一条超时告警')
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
      const closed = await buildApp({ repo, config: { ...config, ingestToken: '' }, logger: false })
      const r = await closed.inject({ method: 'PATCH', url: '/api/v1/metrics', payload: { aqi: 1 }, headers: auth })
      assert.equal(r.statusCode, 503)
      await closed.close()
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
      assert.equal(up.items[0].status, 'reported', '未给 status 的告警从「上报」开始')
      assert.ok(up.items[0].deadline, '自动带上处置时限')
      assert.equal(up.items[0].history[0].action, 'report')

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

    test('外部不能直接改写告警统计', async () => {
      const before = (await inject({ url: '/api/v1/metrics' })).json()
      await inject({ method: 'PATCH', url: '/api/v1/metrics', headers: auth, payload: { alarms: 999, overdue: 9, disposalRate: 1, aqi: 77 } })
      const now = (await inject({ url: '/api/v1/metrics' })).json()
      assert.equal(now.alarms, before.alarms)
      assert.equal(now.overdue, before.overdue)
      assert.equal(now.disposalRate, before.disposalRate)
      assert.equal(now.aqi, 77)
    })

    /* ---------------- 阶段 2：处置流程 ---------------- */

    const newAlarm = async (id, extra = {}) =>
      inject({ method: 'PUT', url: '/api/v1/events', headers: auth, payload: { items: [{ id, level: 'bad', source: 'traffic', text: '测试', pos: [1, 1], ...extra }] } })
    const act = (id, body) => inject({ method: 'POST', url: `/api/v1/events/${id}/actions`, payload: body })
    const metrics = async () => (await inject({ url: '/api/v1/metrics' })).json()

    test('完整流程：派单 → 签收 → 提交 → 核查通过', async () => {
      await newAlarm('wf-1')
      const m0 = await metrics()

      let r = await act('wf-1', { action: 'dispatch', dept: 'traffic-police', actor: '张三' })
      assert.equal(r.statusCode, 200)
      assert.equal(r.json().status, 'dispatched')
      assert.equal(r.json().dept, 'traffic-police')
      assert.equal(r.json().manual, true, '人工操作过的告警不再由模拟器推进')
      r = await act('wf-1', { action: 'accept' })
      r = await act('wf-1', { action: 'submit', note: '已清理现场' })
      assert.equal(r.json().status, 'reviewing')
      assert.equal((await metrics()).alarms, m0.alarms, '办结前一直计入告警')
      r = await act('wf-1', { action: 'approve' })
      const e = r.json()
      assert.equal(e.status, 'closed')
      assert.ok(e.closedAt)
      assert.deepEqual(e.history.map((h) => h.action), ['report', 'dispatch', 'accept', 'submit', 'approve'])
      assert.equal(e.history[1].actor, '张三')
      assert.equal(e.history[3].note, '已清理现场')

      const m1 = await metrics()
      assert.equal(m1.alarms, m0.alarms - 1)
      assert.ok(m1.disposalRate > m0.disposalRate, '处置率随办结上升')

      // 持久化：重新读出来时间线还在
      const got = (await inject({ url: '/api/v1/events/wf-1' })).json()
      assert.equal(got.history.length, 5)
    })

    test('非法流转返回 409，缺参数返回 400，未知事件 404', async () => {
      await newAlarm('wf-2')
      let r = await act('wf-2', { action: 'approve' })
      assert.equal(r.statusCode, 409)
      assert.match(r.json().message, /待派单/)
      r = await act('wf-2', { action: 'dispatch' })
      assert.equal(r.statusCode, 400)
      assert.equal(r.json().error, 'missing_param')
      r = await act('wf-2', { action: 'dispatch', dept: 'nope' })
      assert.equal(r.json().error, 'bad_dept')
      r = await act('wf-2', { action: 'fly' })
      assert.equal(r.statusCode, 400)
      r = await act('wf-missing', { action: 'accept' })
      assert.equal(r.statusCode, 404)
      // info 事件不走流程
      await inject({ method: 'PUT', url: '/api/v1/events', headers: auth, payload: { items: [{ id: 'wf-info', level: 'info', text: '动态' }] } })
      assert.equal((await act('wf-info', { action: 'dispatch', dept: 'power' })).statusCode, 409)
    })

    test('退回与驳回', async () => {
      await newAlarm('wf-3')
      await act('wf-3', { action: 'dispatch', dept: 'power' })
      let r = await act('wf-3', { action: 'return', note: '不属于本单位' })
      assert.equal(r.json().status, 'reported')
      assert.equal(r.json().dept, undefined, '退回后清空部门')
      await act('wf-3', { action: 'dispatch', dept: 'traffic-police' })
      await act('wf-3', { action: 'accept' })
      await act('wf-3', { action: 'submit', note: '完成' })
      r = await act('wf-3', { action: 'reject', note: '照片不清晰' })
      assert.equal(r.json().status, 'processing')
      assert.equal(r.json().closedAt, undefined)
    })

    test('流转通过 WebSocket 广播', async () => {
      await newAlarm('wf-4')
      const ws = new WebSocket(`ws://${base}/api/v1/stream`)
      const msgs = []
      ws.on('message', (raw) => msgs.push(JSON.parse(raw)))
      await new Promise((ok) => ws.on('open', ok))
      await waitFor(() => msgs.some((m) => m.type === 'snapshot'))
      await act('wf-4', { action: 'dispatch', dept: 'power' })
      await waitFor(() => msgs.some((m) => m.type === 'upsert' && m.items[0]?.id === 'wf-4' && m.items[0].status === 'dispatched'))
      ws.close()
    })

    test('外部系统直接改状态：保留时间线并补一条 sync；旧值 open 仍可用', async () => {
      await newAlarm('wf-5')
      await act('wf-5', { action: 'dispatch', dept: 'urban-mgmt' })
      // 12345 系统只推状态，PUT 不带 history / dept
      await inject({ method: 'PUT', url: '/api/v1/events', headers: auth, payload: { items: [{ id: 'wf-5', level: 'bad', source: '12345', text: '测试', status: 'closed' }] } })
      const e = (await inject({ url: '/api/v1/events/wf-5' })).json()
      assert.equal(e.status, 'closed')
      assert.equal(e.dept, 'urban-mgmt', '服务端字段被保留')
      assert.deepEqual(e.history.map((h) => h.action), ['report', 'dispatch', 'sync'])

      await inject({ method: 'PUT', url: '/api/v1/events', headers: auth, payload: { items: [{ id: 'wf-6', level: 'warn', text: '旧客户端', status: 'open' }] } })
      assert.equal((await inject({ url: '/api/v1/events/wf-6' })).json().status, 'reported')
    })

    test('快照总是带上全部未办结告警', async () => {
      // 复用同一个仓库：Postgres 下另起仓库并 reset 会清掉其他用例的数据
      const small = await buildApp({ repo, config: { ...config, snapshotEvents: 2 }, logger: false })
      const s = (await small.inject({ url: '/api/v1/snapshot' })).json()
      const active = (await small.inject({ url: '/api/v1/events?active=true&limit=500' })).json().items
      assert.ok(active.length > 2)
      for (const a of active) assert.ok(s.events.some((e) => e.id === a.id), a.id)
      await small.close()
    })

    test('ACTIONS_REQUIRE_TOKEN=1 时流转需要令牌', async () => {
      const locked = await buildApp({ repo, config: { ...config, actionsRequireToken: true }, logger: false })
      const id = (await locked.inject({ url: '/api/v1/events?status=reported' })).json().items[0].id
      const body = { action: 'dispatch', dept: 'power' }
      assert.equal((await locked.inject({ method: 'POST', url: `/api/v1/events/${id}/actions`, payload: body })).statusCode, 401)
      assert.equal((await locked.inject({ method: 'POST', url: `/api/v1/events/${id}/actions`, payload: body, headers: auth })).statusCode, 200)
      await locked.close()
    })

    test('workflow 元数据', async () => {
      const w = (await inject({ url: '/api/v1/workflow' })).json()
      assert.deepEqual(w.statuses.map((s) => s.id), ['reported', 'dispatched', 'processing', 'reviewing', 'closed'])
      assert.ok(w.departments.length > 3)
      assert.ok(w.actions.find((a) => a.id === 'dispatch').needs.includes('dept'))
    })

    test('事件过滤与删除', async () => {
      const some = (await inject({ url: '/api/v1/events?status=reported,dispatched&limit=500' })).json().items
      assert.ok(some.length && some.every((e) => ['reported', 'dispatched'].includes(e.status)))
      const active = (await inject({ url: '/api/v1/events?active=true&limit=500' })).json().items
      assert.ok(active.every((e) => e.level !== 'info' && e.status !== 'closed'))
      assert.equal((await inject({ url: '/api/v1/events?status=open' })).statusCode, 400, '查询不再接受旧状态')
      const times = active.map((e) => e.time)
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
