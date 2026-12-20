/**
 * 阶段 3：登录、角色权限、会话吊销、登录限流、审计、高德代理。
 *   npm test
 *   TEST_DATABASE_URL=postgres://... npm test
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import WebSocket from 'ws'

import { buildApp } from '../src/app.js'
import { canAct, denyReason, ROLE_ACTIONS } from '../../src/data/roles.js'
import { checkPolicy } from '../src/auth/password.js'
import { createThrottle } from '../src/auth/throttle.js'
import { baseConfig as config, cookieOf, ingest, login, PASSWORD, targets } from './helpers.js'

describe('角色规则（前后端共用）', () => {
  test('领导只读，处置员只能动本部门的单', () => {
    assert.deepEqual(ROLE_ACTIONS.leader, [])
    const ev = { level: 'bad', status: 'dispatched', dept: 'traffic-police' }
    assert.ok(canAct({ role: 'handler', dept: 'traffic-police' }, ev, 'accept'))
    assert.match(denyReason({ role: 'handler', dept: 'power' }, ev, 'accept'), /部门/)
    assert.ok(denyReason({ role: 'leader' }, ev, 'accept'))
    assert.ok(denyReason({ role: 'operator' }, ev, 'accept'))
    assert.ok(canAct({ role: 'operator' }, { ...ev, status: 'reported' }, 'dispatch'))
    assert.ok(canAct({ role: 'admin' }, ev, 'accept'))
    assert.ok(denyReason(null, ev, 'accept'))
  })

  test('口令策略', () => {
    assert.ok(checkPolicy('short1', 'x'))
    assert.ok(checkPolicy('abcdefgh', 'x'), '只有字母')
    assert.ok(checkPolicy('12345678', 'x'), '只有数字')
    assert.ok(checkPolicy('alice123', 'alice123'), '不能与用户名相同')
    assert.equal(checkPolicy('Good2026x', 'alice'), null)
  })

  test('限流：同一 IP + 用户 5 次锁定，同一用户 10 次锁定，成功后清零', () => {
    let t = 0
    const th = createThrottle({ now: () => t })
    for (let i = 0; i < 4; i++) th.fail('1.1.1.1', 'bob')
    assert.equal(th.lockedFor('1.1.1.1', 'bob'), 0)
    th.fail('1.1.1.1', 'BOB')
    assert.ok(th.lockedFor('1.1.1.1', 'bob') > 0, '用户名不区分大小写')
    assert.equal(th.lockedFor('2.2.2.2', 'bob'), 0, '换 IP 暂时不受影响')
    for (let i = 0; i < 5; i++) th.fail(`3.3.3.${i}`, 'bob')
    assert.ok(th.lockedFor('9.9.9.9', 'bob') > 0, '同一用户累计 10 次后任何 IP 都锁')
    t += 16 * 60_000
    assert.equal(th.lockedFor('9.9.9.9', 'bob'), 0, '15 分钟后解锁')
    th.fail('1.1.1.1', 'eve')
    th.reset('1.1.1.1', 'eve')
    assert.equal(th.lockedFor('1.1.1.1', 'eve'), 0)
    th.close()
  })
})

for (const [name, makeRepo] of targets()) {
  describe(`登录与权限 (${name})`, () => {
    let app, repo, base, s

    before(async () => {
      repo = makeRepo()
      await repo.init({ reset: true })
      app = await buildApp({ repo, config, logger: false })
      await app.listen({ port: 0, host: '127.0.0.1' })
      base = `127.0.0.1:${app.server.address().port}`
      s = {}
      for (const u of ['admin', 'leader', 'operator', 'handler', 'handler2']) s[u] = await login(app, u)
    })
    after(async () => {
      await app.close()
      await repo.close()
    })

    const req = (opts) => app.inject(opts)
    const act = (who, id, body) => req({ method: 'POST', url: `/api/v1/events/${id}/actions`, payload: body, headers: who })
    const newAlarm = (id) =>
      req({ method: 'PUT', url: '/api/v1/events', headers: ingest, payload: { items: [{ id, level: 'bad', source: 'traffic', text: '测试', pos: [1, 1] }] } })
    const audits = async (q = '') => (await req({ url: `/api/v1/audit?limit=500${q}`, headers: s.admin })).json().items
    const openWs = (headers) =>
      new Promise((ok, fail) => {
        const ws = new WebSocket(`ws://${base}/api/v1/stream`, { headers })
        ws.once('open', () => ok(ws))
        ws.once('unexpected-response', (_req, res) => fail(Object.assign(new Error('rejected'), { status: res.statusCode })))
        ws.once('error', fail)
      })

    test('未登录：读接口 401，WebSocket 被拒，/auth/config 可读', async () => {
      assert.equal((await req({ url: '/api/v1/snapshot' })).statusCode, 401)
      assert.equal((await req({ url: '/api/v1/events' })).statusCode, 401)
      assert.equal((await req({ method: 'POST', url: '/api/v1/events/x/actions', payload: { action: 'accept' } })).statusCode, 401)
      await assert.rejects(openWs({}), (e) => e.status === 401)
      const c = (await req({ url: '/api/v1/auth/config' })).json()
      assert.equal(c.demo, true)
      assert.ok(c.demoUsers.some((u) => u.username === 'handler' && u.dept === 'traffic-police'))
      assert.ok(c.roles.leader.label)
    })

    test('登录：Cookie 为 HttpOnly + SameSite=Strict，错误统一提示', async () => {
      const r = await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'leader', password: PASSWORD } })
      const c = r.cookies.find((x) => x.name === 'city_session')
      assert.equal(c.httpOnly, true)
      assert.equal(c.sameSite, 'Strict')
      assert.equal(r.json().user.passwordHash, undefined, '不回传口令哈希')
      assert.equal(r.json().user.tokenVersion, undefined)

      const bad = await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'leader', password: 'nope' } })
      const none = await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'ghost', password: 'nope' } })
      assert.equal(bad.statusCode, 401)
      assert.equal(bad.json().message, none.json().message, '不泄露用户是否存在')
      // 用户名不区分大小写
      assert.equal((await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'LEADER', password: PASSWORD } })).statusCode, 200)
    })

    test('篡改或伪造的凭证一律视为未登录', async () => {
      const forged = s.leader.cookie.slice(0, -3) + 'abc'
      assert.equal((await req({ url: '/api/v1/snapshot', headers: { cookie: forged } })).statusCode, 401)
      const other = await buildApp({ repo, config: { ...config, jwtSecret: 'another-secret' }, logger: false })
      const r = await other.inject({ url: '/api/v1/snapshot', headers: s.leader })
      assert.equal(r.statusCode, 401, '换了密钥的旧凭证无效')
      await other.close()
    })

    test('角色：值班员派单 → 本部门处置员签收提交 → 值班员核查', async () => {
      await newAlarm('au-1')
      assert.equal((await act(s.leader, 'au-1', { action: 'dispatch', dept: 'traffic-police' })).statusCode, 403, '领导只读')
      assert.equal((await act(s.handler, 'au-1', { action: 'dispatch', dept: 'traffic-police' })).statusCode, 403, '处置员不能派单')

      let r = await act(s.operator, 'au-1', { action: 'dispatch', dept: 'traffic-police', actor: '冒名' })
      assert.equal(r.statusCode, 200)
      const step = r.json().history.at(-1)
      assert.equal(step.actor, '李值班', '操作人取自登录身份')
      assert.equal(step.role, 'operator')

      r = await act(s.handler2, 'au-1', { action: 'accept' })
      assert.equal(r.statusCode, 403, '城管的人不能签交警的单')
      assert.match(r.json().message, /部门/)
      assert.equal((await act(s.operator, 'au-1', { action: 'accept' })).statusCode, 403, '值班员不能代签收')

      assert.equal((await act(s.handler, 'au-1', { action: 'accept' })).statusCode, 200)
      assert.equal((await act(s.handler, 'au-1', { action: 'submit', note: '已处理' })).statusCode, 200)
      assert.equal((await act(s.handler, 'au-1', { action: 'approve' })).statusCode, 403, '处置员不能自己核查')
      r = await act(s.operator, 'au-1', { action: 'approve' })
      assert.equal(r.json().status, 'closed')
      assert.deepEqual(r.json().history.slice(1).map((h) => h.actor), ['李值班', '王警官', '王警官', '李值班'])
    })

    test('后台系统（INGEST_TOKEN）可执行全部动作，操作人名称由请求指定', async () => {
      await newAlarm('au-2')
      const r = await act(ingest, 'au-2', { action: 'dispatch', dept: 'power', actor: '12345 热线' })
      assert.equal(r.statusCode, 200)
      assert.equal(r.json().history.at(-1).actor, '12345 热线')
      const a = (await audits('&action=incident.dispatch')).find((x) => x.target === 'au-2')
      assert.equal(a.actorName, '12345 热线')
    })

    test('权限不足的尝试也写进审计', async () => {
      await newAlarm('au-3')
      await act(s.leader, 'au-3', { action: 'dispatch', dept: 'power' })
      const fails = await audits('&ok=false&action=incident.dispatch')
      const f = fails.find((x) => x.target === 'au-3')
      assert.ok(f)
      assert.equal(f.actorName, '张局长')
      assert.equal(f.detail.error, 'forbidden')
    })

    test('用户管理只对管理员开放', async () => {
      assert.equal((await req({ url: '/api/v1/users', headers: s.operator })).statusCode, 403)
      assert.equal((await req({ url: '/api/v1/audit', headers: s.leader })).statusCode, 403)
      const users = (await req({ url: '/api/v1/users', headers: s.admin })).json().items
      assert.ok(users.length >= 5)
      assert.ok(users.every((u) => u.passwordHash === undefined))
    })

    test('新建用户：初始口令只回传一次，首次登录必须改口令，改后旧凭证失效', async () => {
      let r = await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'newbie', name: '新同事', role: 'handler' } })
      assert.equal(r.statusCode, 400, '处置员必须有部门')
      r = await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'newbie', name: '新同事', role: 'handler', dept: 'housing' } })
      assert.equal(r.statusCode, 200)
      const initial = r.json().initialPassword
      assert.ok(initial && initial.length >= 12)
      assert.equal(r.json().user.mustChangePassword, true)
      r = await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'NEWBIE', name: 'x', role: 'leader' } })
      assert.equal(r.statusCode, 409, '用户名不区分大小写地唯一')

      const first = await login(app, 'newbie', initial)
      r = await req({ url: '/api/v1/snapshot', headers: first })
      assert.equal(r.statusCode, 403)
      assert.equal(r.json().error, 'must_change_password')
      assert.equal((await req({ url: '/api/v1/auth/me', headers: first })).json().user.mustChangePassword, true)

      const change = (headers, oldPassword, newPassword) => req({ method: 'POST', url: '/api/v1/auth/password', headers, payload: { oldPassword, newPassword } })
      assert.equal((await change(first, 'wrong', 'Better2026')).json().error, 'bad_old_password')
      assert.equal((await change(first, initial, 'weak')).json().error, 'weak_password')
      r = await change(first, initial, 'Better2026')
      assert.equal(r.statusCode, 200)
      const fresh = { cookie: cookieOf(r) }
      assert.equal((await req({ url: '/api/v1/snapshot', headers: fresh })).statusCode, 200, '改口令后直接换发新凭证')
      assert.equal((await req({ url: '/api/v1/snapshot', headers: first })).statusCode, 401, '旧凭证作废')

      const kinds = (await audits()).map((a) => a.action)
      assert.ok(kinds.includes('user.create') && kinds.includes('auth.password'))
    })

    test('停用 / 改角色立即生效：旧凭证失效，实时连接被断开（4001）', async () => {
      await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'temp1', name: '临时', role: 'operator', password: 'Temp2026a' } })
      // 管理员指定的口令不回显，但仍要求首次改
      const ses = await login(app, 'temp1', 'Temp2026a')
      const r0 = await req({ method: 'POST', url: '/api/v1/auth/password', headers: ses, payload: { oldPassword: 'Temp2026a', newPassword: 'Temp2026b' } })
      const ok = { cookie: cookieOf(r0) }
      const id = r0.json().user.id

      const ws = await openWs(ok)
      const closed = new Promise((res) => ws.on('close', (code) => res(code)))
      let r = await req({ method: 'PATCH', url: `/api/v1/users/${id}`, headers: s.admin, payload: { role: 'leader' } })
      assert.equal(r.statusCode, 200)
      assert.equal(await closed, 4001)
      assert.equal((await req({ url: '/api/v1/auth/me', headers: ok })).statusCode, 401)

      const again = await login(app, 'temp1', 'Temp2026b')
      assert.equal((await req({ url: '/api/v1/auth/me', headers: again })).json().user.role, 'leader')
      await req({ method: 'PATCH', url: `/api/v1/users/${id}`, headers: s.admin, payload: { disabled: true } })
      assert.equal((await req({ url: '/api/v1/auth/me', headers: again })).statusCode, 401)
      r = await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'temp1', password: 'Temp2026b' } })
      assert.equal(r.statusCode, 401)
      assert.match(r.json().message, /停用/)

      const upd = (await audits('&action=user.update')).find((a) => a.target === id && a.detail.changes.role)
      assert.deepEqual(upd.detail.changes.role, { from: 'operator', to: 'leader' })
    })

    test('管理员保护：不能停用自己、不能去掉最后一个管理员', async () => {
      const me = (await req({ url: '/api/v1/auth/me', headers: s.admin })).json().user
      assert.equal((await req({ method: 'PATCH', url: `/api/v1/users/${me.id}`, headers: s.admin, payload: { disabled: true } })).statusCode, 409)
      // 另建一个管理员，再试图把他降级：仍保留 admin，允许
      const r = await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'admin2', name: '副管理员', role: 'admin', password: 'Admin2026x' } })
      const id2 = r.json().user.id
      assert.equal((await req({ method: 'PATCH', url: `/api/v1/users/${id2}`, headers: s.admin, payload: { role: 'leader' } })).statusCode, 200)
      // 名字等非安全字段可以改自己
      assert.equal((await req({ method: 'PATCH', url: `/api/v1/users/${me.id}`, headers: s.admin, payload: { name: '系统管理员' } })).statusCode, 200)
    })

    test('重置口令：返回一次性口令，旧口令和旧凭证失效', async () => {
      const r0 = await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'temp2', name: '临时2', role: 'leader' } })
      const id = r0.json().user.id
      const old = await login(app, 'temp2', r0.json().initialPassword)
      const r = await req({ method: 'POST', url: `/api/v1/users/${id}/reset-password`, headers: s.admin })
      const pw = r.json().password
      assert.ok(pw)
      assert.equal((await req({ url: '/api/v1/auth/me', headers: old })).statusCode, 401)
      assert.equal((await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'temp2', password: r0.json().initialPassword } })).statusCode, 401)
      const fresh = await login(app, 'temp2', pw)
      assert.equal((await req({ url: '/api/v1/auth/me', headers: fresh })).json().user.mustChangePassword, true)
      assert.equal((await req({ method: 'POST', url: '/api/v1/users/nope/reset-password', headers: s.admin })).statusCode, 404)
    })

    test('登录限流：连续失败后锁定，正确口令也进不去', async () => {
      await req({ method: 'POST', url: '/api/v1/users', headers: s.admin, payload: { username: 'locky', name: '锁', role: 'leader', password: 'Locky2026' } })
      for (let i = 0; i < 5; i++) await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'locky', password: 'bad' } })
      const r = await req({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'locky', password: 'Locky2026' } })
      assert.equal(r.statusCode, 429)
      const a = (await audits('&action=auth.login&ok=false')).find((x) => x.detail?.reason === 'locked')
      assert.ok(a, '锁定期间的尝试写进审计')
      assert.equal(a.actorName, 'locky')
    })

    test('退出：清除 Cookie 并留审计', async () => {
      const ses = await login(app, 'leader')
      const r = await req({ method: 'POST', url: '/api/v1/auth/logout', headers: ses })
      const c = r.cookies.find((x) => x.name === 'city_session')
      assert.equal(c.value, '')
      assert.ok((await audits('&action=auth.logout')).length >= 1)
    })

    test('审计：后台写入也有记录，可按条件过滤和翻页', async () => {
      await req({ method: 'PATCH', url: '/api/v1/metrics', headers: ingest, payload: { aqi: 60 } })
      // 写接口在响应发出后记审计，稍等一下
      let all = []
      for (let i = 0; i < 50 && !all.some((a) => a.action === 'ingest.patch' && a.target === 'metrics'); i++) {
        all = await audits()
        await new Promise((r) => setTimeout(r, 20))
      }
      const ing = all.find((a) => a.action === 'ingest.patch' && a.target === 'metrics')
      assert.ok(ing, '写接口调用被记录')
      assert.equal(ing.role, 'system')
      assert.equal(ing.detail.status, 200)
      // 新的在前
      assert.ok(all[0].id > all.at(-1).id)
      const page = (await req({ url: `/api/v1/audit?limit=2&beforeId=${all[0].id}`, headers: s.admin })).json().items
      assert.equal(page.length, 2)
      assert.ok(page.every((a) => a.id < all[0].id))
      const leaderId = (await req({ url: '/api/v1/auth/me', headers: s.leader })).json().user.id
      const mine = await audits(`&actorId=${leaderId}`)
      assert.ok(mine.length && mine.every((a) => a.actorId === leaderId))
      // 记录 IP 与时间
      assert.ok(all[0].ip && all[0].at)
      // 过期清理
      const n = await repo.purgeAudit(new Date(Date.now() + 1000).toISOString())
      assert.ok(n >= all.length)
      assert.equal((await audits()).length, 0)
    })

    test('PUBLIC_READ=1：匿名可看大屏，但流转仍要登录', async () => {
      const pub = await buildApp({ repo, config: { ...config, publicRead: true }, logger: false })
      assert.equal((await pub.inject({ url: '/api/v1/snapshot' })).statusCode, 200)
      const id = (await pub.inject({ url: '/api/v1/events?status=reported' })).json().items[0].id
      assert.equal((await pub.inject({ method: 'POST', url: `/api/v1/events/${id}/actions`, payload: { action: 'dispatch', dept: 'power' } })).statusCode, 401)
      await pub.close()
    })
  })
}

describe('高德安全密钥代理', () => {
  let up, upBase, app, repo, cookie
  const seen = []

  before(async () => {
    up = createServer((rq, rs) => {
      seen.push({ url: rq.url, cookie: rq.headers.cookie })
      if (rq.url.startsWith('/fail')) return rq.socket.destroy()
      rs.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'x=1', 'cache-control': 'max-age=60' })
      rs.end(JSON.stringify({ ok: true }))
    })
    await new Promise((ok) => up.listen(0, '127.0.0.1', ok))
    upBase = `http://127.0.0.1:${up.address().port}`
    const { createMemoryRepo } = await import('../src/repo/memory.js')
    repo = createMemoryRepo()
    await repo.init({ reset: true })
    app = await buildApp({
      repo,
      logger: false,
      config: {
        ...config,
        amapSecurityCode: 'SECRET-CODE',
        amapUpstreams: [
          { prefix: 'v4/map/styles', base: `${upBase}/styles` },
          { prefix: '', base: upBase },
        ],
      },
    })
    cookie = (await login(app, 'leader')).cookie
  })
  after(async () => {
    await app.close()
    await repo.close()
    up.close()
  })

  test('要求登录', async () => {
    assert.equal((await app.inject({ url: '/_AMapService/v3/place/text?key=k' })).statusCode, 401)
  })

  test('服务端附加 jscode，忽略客户端传的，不转发 Cookie 和 Set-Cookie', async () => {
    seen.length = 0
    const r = await app.inject({ url: '/_AMapService/v3/place/text?key=k&jscode=FAKE&keywords=%E5%85%89', headers: { cookie } })
    assert.equal(r.statusCode, 200)
    assert.deepEqual(r.json(), { ok: true })
    assert.equal(r.headers['cache-control'], 'max-age=60')
    assert.equal(r.headers['set-cookie'], undefined)
    const u = new URL(seen[0].url, upBase)
    assert.equal(u.pathname, '/v3/place/text')
    assert.deepEqual(u.searchParams.getAll('jscode'), ['SECRET-CODE'])
    assert.equal(u.searchParams.get('keywords'), '光')
    assert.equal(seen[0].cookie, undefined)
  })

  test('按前缀分流到不同上游', async () => {
    seen.length = 0
    await app.inject({ url: '/_AMapService/v4/map/styles?id=1', headers: { cookie } })
    assert.match(seen[0].url, /^\/styles\?id=1&jscode=SECRET-CODE$/)
  })

  test('拒绝路径穿越，上游失败返回 502', async () => {
    assert.equal((await app.inject({ url: '/_AMapService/..%2F..%2Fetc', headers: { cookie } })).statusCode, 400)
    assert.equal((await app.inject({ url: '/_AMapService/fail', headers: { cookie } })).statusCode, 502)
  })

  test('未配置安全密钥时不提供代理', async () => {
    const plain = await buildApp({ repo, config, logger: false })
    const c = (await login(plain, 'leader')).cookie
    assert.equal((await plain.inject({ url: '/_AMapService/v3/x', headers: { cookie: c } })).statusCode, 404)
    assert.equal((await plain.inject({ url: '/api/v1/health' })).json().amapProxy, false)
    await plain.close()
  })
})
