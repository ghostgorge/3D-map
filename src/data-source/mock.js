/**
 * mock 数据源：浏览器内模拟，不需要后端。默认使用，保证「clone 下来就能跑」。
 * 行为与后端 SIMULATE=1 一致（共用 src/data/simulate.js）。
 */
import { seedSnapshot } from '@/data/seed.js'
import { WorkflowError, alarmStats, applyAction } from '@/data/workflow.js'
import { denyReason } from '@/data/roles.js'
import { buildReport, isSameReport } from '@/data/patrol.js'
import { lngLatToScene, sceneToLngLat } from '@/gis/projection.js'
import { createSimulator } from '@/data/simulate.js'
import { applyMessage } from '@/data/protocol.js'
import { MOCK_CONFIG_KEY, readMockConfig } from './configApi.js'

export function createMockSource({ intervalMs = 1600 } = {}) {
  let mirror = null
  let timer = null
  let emit = null
  let offConfig = null
  // 巡查照片：mock 模式只存在本标签页内存里（id → data URL）
  const photos = new Map()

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

    /** 巡查照片：id 与服务端一样取内容的 SHA-256 前 32 位 */
    async upload(dataUrl) {
      const id = await contentId(dataUrl)
      photos.set(id, dataUrl)
      return { id, url: dataUrl }
    },

    attachmentUrl: (id) => photos.get(id) ?? '',

    /** 巡查上报：与服务端同一套规则（src/data/patrol.js） */
    async report(input, user) {
      const existing = mirror?.events.find((e) => e.id === input.id)
      if (existing) {
        if (isSameReport(existing, user)) return existing
        throw new WorkflowError('conflict', '上报编号冲突，请重新提交')
      }
      for (const id of input.attachments ?? []) if (!photos.has(id)) throw new WorkflowError('bad_attachment', '照片还没上传成功，请重试')
      const ev = buildReport(input, user)
      // 服务端由 collections.normalize 补齐另一种坐标，mock 在这里补
      if (ev.lnglat && !ev.pos) ev.pos = lngLatToScene(...ev.lnglat).map((v) => +v.toFixed(3))
      if (ev.pos && !ev.lnglat) ev.lnglat = sceneToLngLat(...ev.pos).map((v) => +v.toFixed(6))
      if (!mirror) mirror = seedSnapshot()
      for (const m of commit({ events: [ev] })) emit?.(m)
      return mirror.events.find((e) => e.id === ev.id) ?? ev
    },

    stop() {
      clearInterval(timer)
      timer = null
      offConfig?.()
      offConfig = null
    },
  }
}

async function contentId(dataUrl) {
  const bytes = new TextEncoder().encode(dataUrl)
  if (globalThis.crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
  }
  // 非安全上下文（http + 局域网 IP）没有 crypto.subtle：退化成简单哈希，mock 下够用
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (const b of bytes) {
    h1 = Math.imul(h1 ^ b, 16777619) >>> 0
    h2 = Math.imul(h2 + b, 2246822519) >>> 0
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(2)
}
