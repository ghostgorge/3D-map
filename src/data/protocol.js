/**
 * 数据消息协议（前端各数据源、后端 WebSocket 共用）
 *
 *   { type: 'snapshot', data: Snapshot }              整体替换（连接 / 重连时）
 *   { type: 'metrics',  data: { ...字段补丁 } }        指标补丁
 *   { type: 'upsert',   collection, items: [记录] }    按 id 新增或整条替换
 *   { type: 'remove',   collection, ids: [id] }        按 id 删除
 *   { type: 'config',   data: { items: [覆盖项] } }      站点配置变更（阶段 4，见 siteConfig.js），整份替换
 *
 * Snapshot = { metrics: {...}, energy: [], env: [], cameras: [], od: [], events: [], config?: { items } }
 *
 * 本文件不依赖 Vue / 浏览器，Node 下可直接 import。
 */

import { COLLECTIONS, seedMetrics } from './seed.js'
import { isActive } from './workflow.js'

/** 客户端最多保留这么多条事件，避免长时间运行内存无限增长。未办结的告警不受此限制 */
export const EVENT_KEEP = 200

export function emptySnapshot() {
  // 指标字段齐全但为 0：HUD 直接调用 toFixed 等方法，缺字段会报错
  const s = { metrics: Object.fromEntries(Object.keys(seedMetrics()).map((k) => [k, 0])) }
  for (const c of COLLECTIONS) s[c] = []
  return s
}

/**
 * 把一条消息应用到快照上（就地修改）。
 * 返回发生了「成员变化」（有记录新增或删除）的集合名列表 ——
 * 图层据此判断是原地刷新读数就够了，还是要重建几何。
 * 只改读数时返回 []。
 */
export function applyMessage(snap, msg) {
  switch (msg?.type) {
    case 'snapshot': {
      const changed = []
      Object.assign(snap.metrics, msg.data.metrics ?? {})
      // 本地兜底快照不带配置：保留现有配置，不当成「配置被清空」
      if (msg.data.config) snap.config = msg.data.config
      for (const c of COLLECTIONS) {
        const next = msg.data[c] ?? []
        if (!sameIds(snap[c], next)) changed.push(c)
        replaceAll(snap[c], next)
      }
      return changed
    }
    case 'metrics':
      Object.assign(snap.metrics, msg.data)
      return []
    case 'config':
      snap.config = msg.data
      return []
    case 'upsert': {
      const list = snap[msg.collection]
      if (!list) return []
      let added = false
      for (const item of msg.items) {
        const i = list.findIndex((x) => x.id === item.id)
        if (i >= 0) list[i] = item
        else {
          list.push(item)
          added = true
        }
      }
      if (msg.collection === 'events' && list.length > EVENT_KEEP) trimEvents(list)
      return added ? [msg.collection] : []
    }
    case 'remove': {
      const list = snap[msg.collection]
      if (!list) return []
      const ids = new Set(msg.ids)
      const kept = list.filter((x) => !ids.has(x.id))
      if (kept.length === list.length) return []
      replaceAll(list, kept)
      return [msg.collection]
    }
    default:
      return []
  }
}

/**
 * 比较两份快照，生成把 prev 变成 next 所需的消息。
 * REST 轮询模式用它把「整份快照」转换成增量，图层只需处理一种输入。
 */
export function diffSnapshots(prev, next) {
  const out = []
  const m = {}
  for (const [k, v] of Object.entries(next.metrics ?? {})) if (prev.metrics[k] !== v) m[k] = v
  if (Object.keys(m).length) out.push({ type: 'metrics', data: m })
  if (next.config && JSON.stringify(prev.config ?? null) !== JSON.stringify(next.config)) {
    out.push({ type: 'config', data: next.config })
  }

  for (const c of COLLECTIONS) {
    const before = new Map((prev[c] ?? []).map((x) => [x.id, x]))
    const items = []
    for (const item of next[c] ?? []) {
      const old = before.get(item.id)
      before.delete(item.id)
      if (!old || JSON.stringify(old) !== JSON.stringify(item)) items.push(item)
    }
    if (items.length) out.push({ type: 'upsert', collection: c, items })
    // 事件流是滚动窗口：服务端窗口外的旧事件不算「被删除」
    if (before.size && c !== 'events') out.push({ type: 'remove', collection: c, ids: [...before.keys()] })
  }
  return out
}

/** 从最旧的开始丢，但未办结的告警一条都不丢：工单面板要靠它们 */
function trimEvents(list) {
  let excess = list.length - EVENT_KEEP
  const kept = list.filter((e) => {
    if (excess > 0 && !isActive(e)) {
      excess--
      return false
    }
    return true
  })
  replaceAll(list, kept)
}

function sameIds(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false
  return true
}

function replaceAll(list, items) {
  list.length = 0
  for (const x of items) list.push(x)
}
