/** 前后端共用的协议与模拟器（src/data/）的单元测试 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { applyMessage, diffSnapshots, emptySnapshot } from '../../src/data/protocol.js'
import { countOpenAlarms, seedSnapshot } from '../../src/data/seed.js'
import { createSimulator } from '../../src/data/simulate.js'
import { mulberry32 } from '../../src/data/city.js'

test('种子快照：id 唯一，告警数与事件一致', () => {
  const s = seedSnapshot()
  for (const c of ['energy', 'env', 'cameras', 'od', 'events']) {
    assert.equal(new Set(s[c].map((x) => x.id)).size, s[c].length, c)
  }
  assert.equal(s.metrics.alarms, countOpenAlarms(s.events))
})

test('applyMessage 区分读数变化与成员变化', () => {
  const s = emptySnapshot()
  assert.deepEqual(applyMessage(s, { type: 'snapshot', data: seedSnapshot() }).sort(), ['cameras', 'energy', 'env', 'events', 'od'])
  const n = { ...s.energy[0], load: 1 }
  assert.deepEqual(applyMessage(s, { type: 'upsert', collection: 'energy', items: [n] }), [])
  assert.equal(s.energy[0].load, 1)
  assert.deepEqual(applyMessage(s, { type: 'upsert', collection: 'energy', items: [{ id: 'new', load: 2 }] }), ['energy'])
  assert.deepEqual(applyMessage(s, { type: 'remove', collection: 'energy', ids: ['new'] }), ['energy'])
  assert.deepEqual(applyMessage(s, { type: 'remove', collection: 'energy', ids: ['missing'] }), [])
})

test('diffSnapshots 的结果应用后两份快照相同', () => {
  const a = seedSnapshot(0)
  const b = structuredClone(a)
  b.metrics.aqi = 99
  b.energy[2].load = 5
  b.env.pop()
  b.cameras.push({ id: 'LC-9999', pos: [1, 1], online: true })
  const msgs = diffSnapshots(a, b)
  for (const m of msgs) applyMessage(a, m)
  assert.deepEqual(a, b)
  assert.deepEqual(diffSnapshots(a, b), [])
})

test('模拟器只返回变化量，不修改入参', () => {
  const s = seedSnapshot(0)
  const frozen = JSON.stringify(s)
  const sim = createSimulator({ rand: mulberry32(1), now: () => 1_700_000_000_000 })
  for (let i = 0; i < 50; i++) {
    const { metrics, upserts } = sim.tick(s)
    assert.ok(!('alarms' in metrics))
    assert.ok(Object.keys(upserts).every((c) => c in s))
  }
  assert.equal(JSON.stringify(s), frozen)
})
