/**
 * mock 数据源：浏览器内模拟，不需要后端。默认使用，保证「clone 下来就能跑」。
 * 行为与后端 SIMULATE=1 一致（共用 src/data/simulate.js）。
 */
import { countOpenAlarms, seedSnapshot } from '@/data/seed.js'
import { createSimulator } from '@/data/simulate.js'
import { applyMessage } from '@/data/protocol.js'

export function createMockSource({ intervalMs = 1600 } = {}) {
  let mirror = null
  let timer = null

  return {
    kind: 'mock',

    async load() {
      mirror = seedSnapshot()
      return structuredClone(mirror)
    },

    start({ onMessage, onStatus }) {
      if (timer) return
      if (!mirror) mirror = seedSnapshot()
      const sim = createSimulator()
      onStatus?.({ state: 'live' })
      timer = setInterval(() => {
        const { metrics, upserts } = sim.tick(mirror)
        const msgs = []
        for (const [collection, items] of Object.entries(upserts)) {
          msgs.push({ type: 'upsert', collection, items })
        }
        for (const m of msgs) applyMessage(mirror, m)
        metrics.alarms = countOpenAlarms(mirror.events)
        applyMessage(mirror, { type: 'metrics', data: metrics })
        msgs.push({ type: 'metrics', data: metrics })
        for (const m of msgs) onMessage(m)
      }, intervalMs)
    },

    stop() {
      clearInterval(timer)
      timer = null
    },
  }
}
