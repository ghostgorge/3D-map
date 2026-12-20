/** 处置状态机（src/data/workflow.js）与相关协议行为的单元测试 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ACTIONS, alarmStats, applyAction, availableActions, isOverdue, normalizeStatus, recordSync, STATUSES, WorkflowError } from '../../src/data/workflow.js'
import { applyMessage, EVENT_KEEP, emptySnapshot } from '../../src/data/protocol.js'
import { makeEvent, seedSnapshot } from '../../src/data/seed.js'
import { createSimulator } from '../../src/data/simulate.js'
import { mulberry32 } from '../../src/data/city.js'

const alarm = (extra) => makeEvent({ level: 'bad', source: 'traffic', text: 't' }, Date.parse('2026-01-01T00:00:00Z'), extra)

test('每个动作的起止状态都在状态集合内', () => {
  for (const [id, a] of Object.entries(ACTIONS)) {
    assert.ok(STATUSES.includes(a.to), id)
    for (const f of a.from) assert.ok(STATUSES.includes(f), id)
  }
})

test('已办结的告警没有可用动作；每个未办结状态至少有一个', () => {
  for (const s of STATUSES) {
    const n = availableActions({ level: 'warn', status: s }).length
    if (s === 'closed') assert.equal(n, 0)
    else assert.ok(n > 0, s)
  }
  assert.deepEqual(availableActions({ level: 'info', status: 'closed' }), [])
})

test('applyAction 不修改入参', () => {
  const e = alarm()
  const frozen = JSON.stringify(e)
  applyAction(e, 'dispatch', { dept: 'power' })
  assert.equal(JSON.stringify(e), frozen)
})

test('非法流转抛出带 code 的错误', () => {
  assert.throws(() => applyAction(alarm(), 'approve'), (err) => err instanceof WorkflowError && err.code === 'bad_transition')
  assert.throws(() => applyAction(alarm(), 'dismiss'), (err) => err.code === 'missing_param')
  assert.throws(() => applyAction(alarm(), 'dismiss', { note: '   ' }), (err) => err.code === 'missing_param', '纯空格不算填写')
})

test('normalizeStatus 兼容阶段 1 的两态', () => {
  assert.equal(normalizeStatus({ level: 'bad', status: 'open' }), 'reported')
  assert.equal(normalizeStatus({ level: 'bad' }), 'reported')
  assert.equal(normalizeStatus({ level: 'info', status: 'open' }), 'closed')
  assert.equal(normalizeStatus({ level: 'warn', status: 'processing' }), 'processing')
})

test('超时与处置率', () => {
  const t0 = Date.parse('2026-01-01T00:00:00Z')
  const e = alarm()
  assert.equal(isOverdue(e, t0 + 3600_000), false)
  assert.equal(isOverdue(e, t0 + 3 * 3600_000), true, '紧急告警 2 小时时限')
  const done = applyAction(e, 'dismiss', { note: '误报', now: t0 })
  assert.equal(isOverdue(done, t0 + 3 * 3600_000), false, '办结后不算超时')
  assert.deepEqual(alarmStats([e, done], t0 + 60_000), { alarms: 1, overdue: 0, disposalRate: 50 })
  assert.equal(alarmStats([], t0).disposalRate, 100)
})

test('recordSync 不会重复记录调用方已写入的步骤', () => {
  const e = alarm()
  const next = applyAction(e, 'dispatch', { dept: 'power' })
  assert.equal(recordSync(e, next).history.length, 2)
  const external = { ...e, status: 'closed', history: undefined }
  assert.deepEqual(recordSync(e, external).history.map((h) => h.action), ['report', 'sync'])
})

test('客户端裁剪事件时不丢未办结的告警', () => {
  const s = emptySnapshot()
  const active = alarm({ id: 'keep-me' })
  applyMessage(s, { type: 'upsert', collection: 'events', items: [active] })
  const infos = Array.from({ length: EVENT_KEEP + 50 }, (_, i) => makeEvent({ level: 'info', text: String(i) }, Date.now() + i))
  applyMessage(s, { type: 'upsert', collection: 'events', items: infos })
  assert.equal(s.events.length, EVENT_KEEP)
  assert.ok(s.events.some((e) => e.id === 'keep-me'))
})

test('种子数据覆盖全部状态，且时间线合法', () => {
  const s = seedSnapshot()
  const alarms = s.events.filter((e) => e.level !== 'info')
  for (const st of STATUSES) assert.ok(alarms.some((e) => e.status === st), st)
  for (const e of alarms) {
    assert.equal(e.history.at(-1).to, e.status, e.id)
    assert.ok(e.deadline, e.id)
  }
})

test('模拟器推进流程：只走合法步骤，不碰人工处理过的告警', () => {
  const s = seedSnapshot(Date.now() - 600_000)
  for (const e of s.events) if (e.level !== 'info') e.manual = e.status === 'dispatched'
  let t = Date.now()
  const sim = createSimulator({ rand: mulberry32(3), now: () => (t += 20_000) })
  const touched = new Set()
  for (let i = 0; i < 200; i++) {
    const { upserts } = sim.tick(s)
    for (const ev of upserts.events ?? []) {
      const prev = s.events.find((x) => x.id === ev.id)
      if (prev && prev.status !== ev.status) {
        touched.add(ev.id)
        assert.ok(!prev.manual, '人工告警不应被推进')
        assert.equal(ev.history.at(-1).from, prev.status)
      }
      applyMessage(s, { type: 'upsert', collection: 'events', items: [ev] })
    }
  }
  assert.ok(touched.size > 0, '模拟器确实推进了一些告警')
})
