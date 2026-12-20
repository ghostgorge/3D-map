/**
 * mock 数据源：浏览器内模拟，不需要后端。默认使用，保证「clone 下来就能跑」。
 * 行为与后端 SIMULATE=1 一致（共用 src/data/simulate.js）。
 */
import { seedSnapshot } from '@/data/seed.js'
import { WorkflowError, alarmStats, applyAction } from '@/data/workflow.js'
import { denyReason } from '@/data/roles.js'
import { createSimulator } from '@/data/simulate.js'
import { applyMessage } from '@/data/protocol.js'
import { MOCK_CONFIG_KEY, readMockConfig } from './configApi.js'

export function createMockSource({ intervalMs = 1600 } = {}) {
  let mirror = null
  let timer = null
  let emit = null
  let offConfig = null

  /** 写入一批 upsert 并重算告警统计，返回要下发的消息 */
  function commit(upserts, metrics = {}) {
    const msgs = []
    for (const [collection, items] of Object.entries(upserts)) {
      const m = { type: 'upsert', collection, items }
      applyMessage(mirror, m)
      msgs.push(m)
    }
    const all = { ...metrics, ...alarmStats(mirror.events) }
    applyMessage(mirror, { type: 'metrics', data: all })
    msgs.push({ type: 'metrics', data: all })
    return msgs
  }

  return {
    kind: 'mock',

    async load() {
      mirror = seedSnapshot()
      // 配置后台的覆盖项（mock 模式存在 localStorage，见 configApi.js）
      return { ...structuredClone(mirror), config: { items: readMockConfig() } }
    },

    start({ onMessage, onStatus }) {
      if (timer) return
      if (!mirror) mirror = seedSnapshot()
      const sim = createSimulator()
      onStatus?.({ state: 'live' })
      emit = onMessage
      // 配置后台在别的标签页（storage 事件）或本页（city-config 事件）改了配置
      const onStorage = (e) => {
        if (e.key === MOCK_CONFIG_KEY) onMessage({ type: 'config', data: { items: readMockConfig() } })
      }
      const onLocal = (e) => onMessage({ type: 'config', data: e.detail })
      window.addEventListener('storage', onStorage)
      window.addEventListener('city-config', onLocal)
      offConfig = () => {
        window.removeEventListener('storage', onStorage)
        window.removeEventListener('city-config', onLocal)
      }
      timer = setInterval(() => {
        const { metrics, upserts } = sim.tick(mirror)
        for (const m of commit(upserts, metrics)) onMessage(m)
      }, intervalMs)
    },

    /** 工单流转：在本地执行，与服务端用同一个状态机、同一套角色规则 */
    async act(id, action, params, user) {
      const cur = mirror?.events.find((e) => e.id === id)
      if (!cur) throw new Error('事件不存在')
      const deny = denyReason(user, cur, action)
      if (deny) throw new WorkflowError('forbidden', deny)
      const next = {
        ...applyAction(cur, action, { ...params, actor: user.name, actorId: user.id, role: user.role }),
        manual: true,
      }
      for (const m of commit({ events: [next] })) emit?.(m)
      return next
    },

    stop() {
      clearInterval(timer)
      timer = null
      offConfig?.()
      offConfig = null
    },
  }
}
