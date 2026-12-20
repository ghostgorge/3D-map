/**
 * 阶段 4：站点配置（配置后台）。合并规则的单元测试 + 接口测试（内存 / PostgreSQL）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import WebSocket from 'ws'

import { buildApp } from '../src/app.js'
import { DEFAULT_CARDS, cardTone, formatCard, mergeKind, validateItem } from '../../src/data/siteConfig.js'
import { defaultsFor, isBuiltin } from '../../src/data/siteDefaults.js'
import { LANDMARKS } from '../../src/data/city.js'
import { baseConfig as config, login, targets, waitFor } from './helpers.js'

describe('配置合并规则', () => {
  test('默认值与 city.js 一致，且是独立拷贝', () => {
    const lm = defaultsFor('landmark')
    assert.equal(lm.length, LANDMARKS.length)
    lm[0].name = 'x'
    assert.notEqual(defaultsFor('landmark')[0].name, 'x')
    assert.ok(isBuiltin('layer', 'terrain'))
    assert.ok(!isBuiltin('landmark', 'nope'))
    assert.equal(defaultsFor('card').length, DEFAULT_CARDS.length)
  })

  test('覆盖、隐藏、新增；不合格的新增项被跳过', () => {
    const defaults = defaultsFor('landmark')
    const items = [
      { kind: 'landmark', id: 'guangyue', data: { name: '光岳楼（改）' } },
      { kind: 'landmark', id: 'tieta', deleted: true, data: {} },
      { kind: 'landmark', id: 'new1', data: { name: '新地标', layer: 'tourism', pos: [5, 5] } },
      { kind: 'landmark', id: 'broken', data: { name: '缺坐标' } },
    ]
    const out = mergeKind('landmark', defaults, items)
    assert.equal(out.find((x) => x.id === 'guangyue').name, '光岳楼（改）')
    assert.equal(out.find((x) => x.id === 'guangyue')._source, 'override')
    assert.equal(out.find((x) => x.id === 'guangyue').desc, defaults[0].desc, '没改的字段保留默认')
    assert.ok(!out.some((x) => x.id === 'tieta'))
    assert.equal(out.find((x) => x.id === 'new1')._source, 'custom')
    assert.ok(!out.some((x) => x.id === 'broken'))
    assert.equal(out.length, defaults.length)
  })

  test('图层和片区不能删除；常驻图层不能隐藏', () => {
    const layers = mergeKind('layer', defaultsFor('layer'), [
      { kind: 'layer', id: 'terrain', data: { hidden: true, defaultOn: false, name: '地形' } },
      { kind: 'layer', id: 'traffic', deleted: true, data: {} },
      { kind: 'layer', id: 'fake', data: { name: 'x' } },
    ])
    const t = layers.find((l) => l.id === 'terrain')
    assert.equal(t.name, '地形')
    assert.equal(t.hidden, false)
    assert.equal(t.defaultOn, true)
    assert.ok(layers.some((l) => l.id === 'traffic'))
    assert.ok(!layers.some((l) => l.id === 'fake'))
  })

  test('指标卡排序、格式化与阈值', () => {
    const cards = mergeKind('card', defaultsFor('card'), [
      { kind: 'card', id: 'aqi', data: { order: 1 } },
      { kind: 'card', id: 'water', data: { key: 'waterLevel', label: '东昌湖水位', unit: 'm', digits: 2, order: 99 } },
    ])
    assert.equal(cards[0].id, 'aqi')
    assert.equal(cards.at(-1).id, 'water')
    assert.equal(formatCard({ digits: 0 }, 23287), '23,287')
    assert.equal(formatCard({ digits: 1 }, 99.64), '99.6')
    assert.equal(formatCard({ digits: 1 }, undefined), '—')
    const online = DEFAULT_CARDS.find((c) => c.id === 'online')
    assert.equal(cardTone(online, 94), 'warn', '在线率越低越坏')
    assert.equal(cardTone(online, 99), '')
    const aqi = DEFAULT_CARDS.find((c) => c.id === 'aqi')
    assert.equal(cardTone(aqi, 120), 'bad')
    assert.equal(cardTone(aqi, 80), 'warn')
  })

  test('校验', () => {
    assert.equal(validateItem('landmark', { name: 'a', layer: 'tourism', pos: [1, 2] }, { isNew: true }), null)
    assert.match(validateItem('landmark', { name: 'a', layer: 'tourism' }, { isNew: true }), /位置/)
    assert.match(validateItem('landmark', { pos: [9999, 0] }), /范围/)
    assert.match(validateItem('landmark', { layer: 'mars' }), /取值/)
    assert.match(validateItem('landmark', { color: 'red' }), /不支持/)
    assert.match(validateItem('district', { metrics: [{ label: 'x', value: 1, max: 0 }] }), /范围/)
    assert.match(validateItem('card', { key: '1bad', label: 'x' }, { isNew: true }), /格式/)
    assert.match(validateItem('landmark', { metrics: [{ label: 'a', value: 'b', extra: 1 }] }), /未知字段/)
  })
})

for (const [name, makeRepo] of targets()) {
  describe(`配置接口 (${name})`, () => {
    let app, repo, base, admin, operator

    before(async () => {
      repo = makeRepo()
      await repo.init({ reset: true })
      app = await buildApp({ repo, config, logger: false })
      await app.listen({ port: 0, host: '127.0.0.1' })
      base = `127.0.0.1:${app.server.address().port}`
      admin = await login(app, 'admin')
      operator = await login(app, 'operator')
    })
    after(async () => {
      await app.close()
      await repo.close()
    })

    const put = (kind, id, body, who = admin) => app.inject({ method: 'PUT', url: `/api/v1/config/${kind}/${id}`, payload: body, headers: who })
    const del = (kind, id, who = admin) => app.inject({ method: 'DELETE', url: `/api/v1/config/${kind}/${id}`, headers: who })
    const items = async () => (await app.inject({ url: '/api/v1/config', headers: operator })).json().items

    test('只有管理员能改，登录用户都能读，未登录不能读', async () => {
      assert.equal((await put('landmark', 'guangyue', { data: { name: 'x' } }, operator)).statusCode, 403)
      assert.equal((await app.inject({ url: '/api/v1/config' })).statusCode, 401)
      assert.equal((await app.inject({ url: '/api/v1/config', headers: operator })).statusCode, 200)
      assert.equal((await app.inject({ url: '/api/v1/config/defaults', headers: operator })).statusCode, 403)
      const d = (await app.inject({ url: '/api/v1/config/defaults', headers: admin })).json()
      assert.equal(d.landmark.length, LANDMARKS.length)
    })

    test('修改内置地标 → 进快照、推送 WebSocket、写审计；恢复默认', async () => {
      const ws = new WebSocket(`ws://${base}/api/v1/stream`, { headers: operator })
      const msgs = []
      ws.on('message', (raw) => msgs.push(JSON.parse(raw)))
      await new Promise((ok) => ws.on('open', ok))
      await waitFor(() => msgs.some((m) => m.type === 'snapshot'))

      let r = await put('landmark', 'guangyue', { data: { name: '光岳楼', desc: '新简介', pos: [0.5, 0.5] } })
      assert.equal(r.statusCode, 200)
      assert.equal(r.json().updatedBy, '系统管理员')
      await waitFor(() => msgs.some((m) => m.type === 'config' && m.data.items.some((i) => i.id === 'guangyue')))

      const snap = (await app.inject({ url: '/api/v1/snapshot', headers: operator })).json()
      assert.equal(snap.config.items.find((i) => i.id === 'guangyue').data.desc, '新简介')

      const a = (await app.inject({ url: '/api/v1/audit?action=config', headers: admin })).json().items[0]
      assert.equal(a.action, 'config.update')
      assert.equal(a.target, 'landmark:guangyue')
      assert.equal(a.detail.after.desc, '新简介')

      r = await del('landmark', 'guangyue')
      assert.equal(r.json().restored, true)
      assert.ok(!(await items()).some((i) => i.id === 'guangyue'))
      assert.equal((await del('landmark', 'guangyue')).statusCode, 404, '没改过的无需恢复')
      const reset = (await app.inject({ url: '/api/v1/audit?action=config.reset', headers: admin })).json().items
      assert.equal(reset.length, 1)
      ws.close()
    })

    test('新增与删除地标；新增必须字段齐全', async () => {
      let r = await put('landmark', 'pier', { data: { name: '东关码头' } })
      assert.equal(r.statusCode, 400)
      assert.match(r.json().message, /缺少/)
      r = await put('landmark', 'pier', { data: { name: '东关码头', layer: 'tourism', pos: [22, 3], metrics: [{ label: '泊位', value: '12 个' }] } })
      assert.equal(r.statusCode, 200)
      assert.ok((await items()).some((i) => i.id === 'pier'))
      r = await put('landmark', 'pier', { deleted: true })
      assert.equal(r.json().removed, true)
      assert.ok(!(await items()).some((i) => i.id === 'pier'))
      // 隐藏内置地标
      r = await put('landmark', 'tieta', { deleted: true })
      assert.equal(r.json().deleted, true)
      await del('landmark', 'tieta')
    })

    test('图层、片区只能改不能删不能新增；校验错误返回 400 并留审计', async () => {
      assert.equal((await put('layer', 'traffic', { data: { defaultOn: false, name: '车流' } })).statusCode, 200)
      assert.equal((await put('layer', 'traffic', { deleted: true })).statusCode, 400)
      assert.equal((await put('layer', 'newlayer', { data: { name: 'x' } })).statusCode, 404)
      assert.equal((await put('district', 'ancient', { data: { intro: '简介', metrics: [{ label: '客流', value: 4, unit: '万', max: 6 }] } })).statusCode, 200)
      assert.equal((await put('district', 'ancient', { data: { bounds: {} } })).statusCode, 400, '范围不可配置')
      assert.equal((await put('district', 'ancient', { deleted: true })).statusCode, 400)
      assert.equal((await put('landmark', 'bad id!', { data: {} })).statusCode, 400)
      const fails = (await app.inject({ url: '/api/v1/audit?action=config&ok=false', headers: admin })).json().items
      assert.ok(fails.length >= 3)
    })

    test('指标卡：内置卡不能改字段，可以新增外部指标卡', async () => {
      assert.equal((await put('card', 'aqi', { data: { key: 'pm25' } })).statusCode, 400)
      assert.equal((await put('card', 'aqi', { data: { label: 'AQI', warn: 60 } })).statusCode, 200)
      assert.equal((await put('card', 'dup', { data: { key: 'alarms', label: '告警' } })).statusCode, 400)
      assert.equal((await put('card', 'water', { data: { key: 'waterLevel', label: '东昌湖水位', unit: 'm', digits: 2 } })).statusCode, 200)
      // 外部系统推这个新指标
      await app.inject({ method: 'PATCH', url: '/api/v1/metrics', headers: { authorization: `Bearer ${config.ingestToken}` }, payload: { waterLevel: 33.12 } })
      const snap = (await app.inject({ url: '/api/v1/snapshot', headers: operator })).json()
      assert.equal(snap.metrics.waterLevel, 33.12)
      assert.ok(snap.config.items.some((i) => i.id === 'water'))
    })
  })
}
