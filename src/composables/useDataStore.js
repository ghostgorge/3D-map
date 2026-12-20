import { reactive, shallowReactive } from 'vue'

import { COLLECTIONS, seedSnapshot } from '@/data/seed.js'
import { applyMessage, emptySnapshot } from '@/data/protocol.js'
import { DATA_CONFIG, createDataSource } from '@/data-source/index.js'
import { isUnauthorized } from '@/data-source/http.js'
import { useSiteConfig } from '@/composables/useSiteConfig.js'

const siteConfig = useSiteConfig()

/**
 * 业务数据的全局单例。
 *
 *   data.metrics        全域指标（深响应式，HUD 直接绑定）
 *   data.<collection>   记录数组（浅响应式：整条替换时触发，记录内部字段不追踪）
 *   revs.<collection>   任何变化都 +1 —— 图层 watch 它来原地刷新读数（颜色、高度）
 *   members.<collection> 有记录新增 / 删除时才 +1 —— CityScene 用它做图层的 :key 重建几何
 *   status              数据源连接状态，TopBar 显示；state = unauthorized 表示登录失效（Root 据此回到登录页）
 *
 * 为什么记录数组用 shallowReactive：
 * 监控点位有两百多条，深响应式会给每个字段建 Proxy，而三维图层只在
 * revs 变化时批量读一遍，逐字段追踪没有收益、只有开销。
 */

const data = reactive({ metrics: {} })
for (const c of COLLECTIONS) data[c] = shallowReactive([])

const revs = reactive(Object.fromEntries(COLLECTIONS.map((c) => [c, 0])))
const members = reactive(Object.fromEntries(COLLECTIONS.map((c) => [c, 0])))

const status = reactive({
  source: DATA_CONFIG.source,
  state: 'idle', // idle | loading | live | reconnecting | offline | unauthorized
  fallback: false, // true = 后端没连上，正在显示内置种子数据
  error: null,
  lastUpdate: 0,
  messages: 0,
})

let source = null

function apply(msg) {
  // 站点配置（阶段 4）：交给 useSiteConfig 落到 city.js 和 HUD
  if (msg.type === 'config') siteConfig.apply(msg.data)
  else if (msg.type === 'snapshot' && msg.data.config) siteConfig.apply(msg.data.config)
  const changed = applyMessage(data, msg)
  if (msg.type === 'snapshot') for (const c of COLLECTIONS) revs[c]++
  else if (msg.collection) revs[msg.collection]++
  for (const c of changed) members[c]++
  status.lastUpdate = Date.now()
  status.messages++
  if (status.fallback && msg.type === 'snapshot') status.fallback = false
}

/**
 * 首屏加载。在 app.mount() 之前 await，保证图层第一次构建时就拿到真实数据，
 * 不会先画一遍种子数据、再整层重建。
 * 失败时按 VITE_DATA_FALLBACK 处理，但仍会 start()，由数据源自己重试恢复。
 */
async function bootstrap() {
  if (source) return
  source = createDataSource()
  status.state = 'loading'
  try {
    const snap = await source.load()
    apply({ type: 'snapshot', data: snap })
    status.state = 'live'
  } catch (e) {
    if (isUnauthorized(e)) {
      // 不是后端故障，不用兜底数据：交给登录页
      status.state = 'unauthorized'
      status.error = '登录已失效'
      return
    }
    console.warn(`[data] ${source.kind} 首屏加载失败：${e.message}`)
    status.error = e.message
    status.state = 'offline'
    const useSeed = DATA_CONFIG.fallback === 'seed'
    apply({ type: 'snapshot', data: useSeed ? seedSnapshot() : emptySnapshot() })
    // 放在 apply 之后：apply 收到快照会清掉 fallback，而这份快照是本地的，不算恢复
    status.fallback = useSeed
  }
}

function start() {
  if (!source) throw new Error('useDataStore: 先 await bootstrap() 再 start()')
  if (status.state === 'unauthorized') return
  source.start({
    onMessage: (msg) => {
      apply(msg)
      if (status.state !== 'live') status.state = 'live'
    },
    onStatus: (s) => {
      Object.assign(status, s)
      if (s.state === 'live') status.error = null
    },
  })
}

function stop() {
  source?.stop()
}

/**
 * 退出登录 / 登录失效时调用：停掉数据源并清空本地数据，下次 bootstrap() 重新拉取。
 * 只清数据不动图层：Root 在登录页下面保留三维场景，避免重建 WebGL 上下文。
 */
function reset() {
  source?.stop()
  source = null
  apply({ type: 'snapshot', data: emptySnapshot() })
  Object.assign(status, { state: 'idle', fallback: false, error: null })
}

/**
 * 工单流转。成功后立即把服务端返回的记录写入本地，不等推送 ——
 * rest 模式要等下一次轮询，界面不能卡在那里。推送随后到达时重复写入是幂等的。
 */
async function act(id, action, params = {}, user = null) {
  if (!source?.act) throw new Error('当前数据源不支持工单操作')
  let rec
  try {
    rec = await source.act(id, action, params, user)
  } catch (e) {
    if (isUnauthorized(e)) {
      source.stop()
      status.state = 'unauthorized'
    }
    throw e
  }
  apply({ type: 'upsert', collection: 'events', items: [rec] })
  return rec
}

/** 调用数据源，401 时停掉数据源并标记登录失效（同 act） */
async function guarded(fn) {
  try {
    return await fn()
  } catch (e) {
    if (isUnauthorized(e)) {
      source?.stop()
      status.state = 'unauthorized'
    }
    throw e
  }
}

/** 移动端巡查（阶段 7）：上传一张照片（data URL），返回 { id } */
function upload(dataUrl) {
  if (!source?.upload) return Promise.reject(new Error('当前数据源不支持上传照片'))
  return guarded(() => source.upload(dataUrl))
}

/** 巡查上报。成功后立即写入本地（同 act） */
async function report(input, user = null) {
  if (!source?.report) throw new Error('当前数据源不支持上报')
  const rec = await guarded(() => source.report(input, user))
  apply({ type: 'upsert', collection: 'events', items: [rec] })
  return rec
}

/** 照片地址（mock 模式是本标签页内存里的 data URL） */
function attachmentUrl(id) {
  return source?.attachmentUrl?.(id) ?? ''
}

/** 按 id 取最新记录。拾取回调里用它，保证详情卡显示的是点击那一刻的读数 */
function get(collection, id) {
  return data[collection]?.find((x) => x.id === id) ?? null
}

/** 取当前记录的普通数组副本，供图层构建几何 */
function list(collection) {
  return [...(data[collection] ?? [])]
}

if (typeof window !== 'undefined') {
  // 与 __renderGuard 等诊断入口保持一致，方便现场排查
  window.__data = { data, status, revs, members, config: DATA_CONFIG }
}

export function useDataStore() {
  return { data, revs, members, status, bootstrap, start, stop, reset, get, list, act, upload, report, attachmentUrl }
}
