/**
 * 阶段 7：移动端巡查（上报、照片、回传）。内存仓库必跑；设置 TEST_DATABASE_URL 时再对 PostgreSQL 跑一遍。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { buildApp } from '../src/app.js'
import { baseConfig, login, targets } from './helpers.js'
import { buildReport, eventAttachments, newPatrolId, sniffImage } from '../../src/data/patrol.js'

// 最小的「看起来像 JPEG」的内容：文件头 + 随机填充（服务端只按文件头识别类型）
const fakeJpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`photo-${seed}-`.repeat(20))])
const b64 = (buf) => `data:image/jpeg;base64,${buf.toString('base64')}`

test('patrol.js：文件头识别、上报记录', () => {
  assert.equal(sniffImage(fakeJpeg(1)), 'image/jpeg')
  assert.equal(sniffImage(Buffer.from('<svg onload=alert(1)>')), null)
  const id = newPatrolId(0, () => 0.5)
  assert.match(id, /^patrol-0-/)
  const ev = buildReport({ id, level: 'warn', text: ' 井盖缺失 ', location: { lnglat: [115.98, 36.45], accuracy: 8, by: 'gps' }, attachments: ['a'.repeat(32)] }, { id: 'u1', name: '王', role: 'handler', dept: 'urban-mgmt' }, 0)
  assert.equal(ev.status, 'reported')
  assert.equal(ev.text, '井盖缺失')
  assert.deepEqual(ev.lnglat, [115.98, 36.45], '没给事件位置时用手机定位')
  assert.equal(ev.deadline, new Date(24 * 3600_000).toISOString())
  assert.deepEqual(eventAttachments(ev), ['a'.repeat(32)])
  assert.throws(() => buildReport({ id, level: 'warn', text: 'x', lnglat: [1, 1] }, { id: 'l', name: '张', role: 'leader' }), { code: 'forbidden' })
  assert.throws(() => buildReport({ id, level: 'info', text: 'x', lnglat: [1, 1] }, { id: 'u', name: 'a', role: 'operator' }), { code: 'missing_param' })
  assert.throws(() => buildReport({ id, level: 'bad', text: 'x' }, { id: 'u', name: 'a', role: 'operator' }), /定位/)
})

for (const [name, makeRepo] of targets()) {
  describe(`移动端巡查（${name}）`, () => {
    let app, repo, handler, handler2, operator, leader
    const post = (url, payload, headers) => app.inject({ method: 'POST', url, payload, headers })
    const upload = (buf, who = handler) => post('/api/v1/attachments', { data: b64(buf) }, who)

    before(async () => {
      repo = makeRepo()
      await repo.init({ reset: true })
      app = await buildApp({ repo, config: baseConfig, logger: false })
      handler = await login(app, 'handler') // 交警大队
      handler2 = await login(app, 'handler2') // 城管执法局
      operator = await login(app, 'operator')
      leader = await login(app, 'leader')
    })
    after(async () => {
      await app.close()
      await repo.close()
    })

    test('照片：上传幂等、按文件头校验、读取要登录', async () => {
      const r = await upload(fakeJpeg('a'))
      assert.equal(r.statusCode, 201, r.body)
      const { id, url, mime, size } = r.json()
      assert.match(id, /^[a-f0-9]{32}$/)
      assert.equal(mime, 'image/jpeg')
      assert.equal(size, fakeJpeg('a').length)
      assert.equal((await upload(fakeJpeg('a'))).json().id, id, '同一张照片同一个 id')

      const bad = await post('/api/v1/attachments', { data: Buffer.from('<html><script>alert(1)</script>').toString('base64') }, handler)
      assert.equal(bad.statusCode, 400)
      assert.equal(bad.json().error, 'bad_attachment')
      assert.equal((await post('/api/v1/attachments', { data: b64(fakeJpeg('x')) })).statusCode, 401)

      const got = await app.inject({ url, headers: leader })
      assert.equal(got.statusCode, 200)
      assert.equal(got.headers['content-type'], 'image/jpeg')
      assert.equal(got.headers['x-content-type-options'], 'nosniff')
      assert.deepEqual(got.rawPayload, fakeJpeg('a'))
      assert.equal((await app.inject({ url })).statusCode, 401)
      assert.equal((await app.inject({ url: '/api/v1/attachments/' + 'f'.repeat(32), headers: leader })).statusCode, 404)
    })

    test('上报 → 派单 → 签收 → 拍照回传 → 核查办结', async () => {
      const p1 = (await upload(fakeJpeg('scene1'), handler2)).json().id
      const id = newPatrolId()
      const report = { id, level: 'warn', text: '人行道井盖缺失', location: { lnglat: [115.985, 36.456], accuracy: 12, by: 'gps' }, attachments: [p1] }

      assert.equal((await post('/api/v1/events/report', report, leader)).statusCode, 403, '领导只读')
      const r = await post('/api/v1/events/report', report, handler2)
      assert.equal(r.statusCode, 201, r.body)
      const ev = r.json()
      assert.equal(ev.status, 'reported')
      assert.equal(ev.source, 'patrol')
      assert.equal(ev.reporter.name, '赵队员')
      assert.ok(ev.pos?.length === 2 && ev.deadline, '补齐场景坐标与时限')
      assert.deepEqual(ev.history[0].attachments, [p1])

      // 弱网重试：同一个人重复提交 → 返回同一条；别人用同一个 id → 冲突
      const again = await post('/api/v1/events/report', report, handler2)
      assert.equal(again.statusCode, 200)
      assert.equal(again.json().history.length, 1)
      assert.equal((await post('/api/v1/events/report', { ...report, attachments: [] }, handler)).statusCode, 409)

      // 照片已经挂到这条事件上，不能再用于别的事件
      const other = await post('/api/v1/events/report', { ...report, id: newPatrolId() }, handler2)
      assert.equal(other.statusCode, 400)
      assert.match(other.json().message, /其他事件/)
      // 也不能引用别人的照片
      const p2 = (await upload(fakeJpeg('mine'), handler)).json().id
      assert.equal((await post('/api/v1/events/report', { ...report, id: newPatrolId(), attachments: [p2] }, handler2)).statusCode, 400)

      const act = (body, who) => post(`/api/v1/events/${id}/actions`, body, who)
      assert.equal((await act({ action: 'dispatch', dept: 'traffic-police' }, operator)).statusCode, 200)
      assert.equal((await act({ action: 'accept', location: { lnglat: [115.9851, 36.4561], by: 'gps' } }, handler)).statusCode, 200)

      const p3 = (await upload(fakeJpeg('done'), handler)).json().id
      const sub = await act({ action: 'submit', note: '已加装临时盖板并设置围挡', attachments: [p2, p3], location: { lnglat: [115.9851, 36.4561], accuracy: 6, by: 'gps' } }, handler)
      assert.equal(sub.statusCode, 200, sub.body)
      const step = sub.json().history.at(-1)
      assert.deepEqual(step.attachments, [p2, p3])
      assert.equal(step.location.accuracy, 6)
      assert.equal(step.actor, '王警官')
      assert.deepEqual(eventAttachments(sub.json()), [p1, p2, p3])

      assert.equal((await act({ action: 'approve' }, operator)).json().status, 'closed')

      const audit = (await app.inject({ url: '/api/v1/audit?action=incident', headers: await login(app, 'admin') })).json().items
      assert.ok(audit.some((a) => a.action === 'incident.report' && a.target === id))
      assert.equal(audit.find((a) => a.action === 'incident.submit' && a.target === id).detail.photos, 2)
    })

    test('回传时照片未上传 → 400，工单状态不变', async () => {
      const id = newPatrolId()
      await post('/api/v1/events/report', { id, level: 'bad', text: '树木倒伏', lnglat: [115.98, 36.45] }, operator)
      await post(`/api/v1/events/${id}/actions`, { action: 'dispatch', dept: 'traffic-police' }, operator)
      await post(`/api/v1/events/${id}/actions`, { action: 'accept' }, handler)
      const r = await post(`/api/v1/events/${id}/actions`, { action: 'submit', note: '已清理', attachments: ['0'.repeat(32)] }, handler)
      assert.equal(r.statusCode, 400)
      assert.equal((await app.inject({ url: `/api/v1/events/${id}`, headers: leader })).json().status, 'processing')
    })

    test('未提交的照片 24 小时后清理', async () => {
      const id = (await upload(fakeJpeg('orphan'))).json().id
      assert.equal(await repo.purgeAttachments(new Date(Date.now() - 3600_000).toISOString()), 0, '未过期不清理')
      assert.ok((await repo.purgeAttachments(new Date(Date.now() + 1000).toISOString())) >= 1)
      assert.equal(await repo.getAttachment(id), null)
    })
  })
}
