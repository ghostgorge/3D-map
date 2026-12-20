/**
 * 移动端「待发送」队列：弱网 / 断网时上报、回传先存在手机上，有网后自动按顺序重发。
 *
 *   每一项 = 若干张照片 + 一次上报（report）或一次工单动作（act）
 *   发送顺序：先逐张传照片（已传成功的记下 id，重试时跳过），再提交上报 / 动作
 *   幂等：照片 id 是内容哈希、上报 id 在入队时就生成，重发不会重复建单；
 *         动作重发时如果服务端已经执行过（返回 409，但最后一步就是我做的这个动作），视为成功
 *
 * 存在 localStorage（按用户区分），关掉页面再打开也还在。照片多时可能超出浏览器的存储上限（约 5 MB），
 * 这时只存在内存里，界面会提示「请勿关闭页面」。
 */
import { computed, reactive } from 'vue'

import { useDataStore } from '@/composables/useDataStore.js'

const store = useDataStore()

const state = reactive({
  items: [],
  done: [], // 最近发送成功的，界面上显示几秒
  sending: false,
  memoryOnly: false, // localStorage 放不下
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
})

let user = null
let timer = null

const keyOf = () => `city_outbox:${user?.id ?? 'anon'}`

function persist() {
  try {
    localStorage.setItem(keyOf(), JSON.stringify(state.items))
    state.memoryOnly = false
  } catch {
    state.memoryOnly = true
  }
}

/** 登录后调用：读出这个用户上次没发完的，开始自动重发 */
function init(u) {
  user = u
  try {
    state.items = JSON.parse(localStorage.getItem(keyOf()) || '[]').map((i) => ({ ...i, state: i.state === 'sending' ? 'pending' : i.state, nextAt: 0 }))
  } catch {
    state.items = []
  }
  if (!timer) {
    timer = setInterval(() => flush(), 10_000)
    window.addEventListener('online', () => {
      state.online = true
      flush(true)
    })
    window.addEventListener('offline', () => (state.online = false))
  }
  flush(true)
}

function stop() {
  clearInterval(timer)
  timer = null
  user = null
  state.items = []
}

/**
 * 入队并立即尝试发送。返回入队的项（界面据此显示「已提交 / 等待网络」）。
 *   kind: 'report' → payload = 上报内容（不含 attachments）
 *   kind: 'act'    → payload = { eventId, action, params }
 */
function enqueue({ kind, title, payload, photos = [] }) {
  const item = {
    key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    title,
    payload,
    photos,
    photoIds: photos.map(() => null),
    state: 'pending',
    error: '',
    tries: 0,
    nextAt: 0,
    createdAt: new Date().toISOString(),
  }
  state.items.push(item)
  persist()
  flush(true)
  return item
}

function remove(key) {
  state.items = state.items.filter((i) => i.key !== key)
  persist()
}

/** 失败的项重新排队（用户点「重试」） */
function retry(key) {
  const i = state.items.find((x) => x.key === key)
  if (!i) return
  Object.assign(i, { state: 'pending', error: '', nextAt: 0 })
  persist()
  flush(true)
}

/**
 * 网络类错误（值得自动重试）：没有 HTTP 状态（断网 / 超时）、5xx、429。
 * 带 code 没有 status 的是本地（mock）的业务错误，不重试。
 */
const transient = (e) => (e?.status ? e.status >= 500 || e.status === 429 : !e?.code)

async function send(item) {
  for (let i = 0; i < item.photos.length; i++) {
    if (item.photoIds[i]) continue
    item.photoIds[i] = (await store.upload(item.photos[i])).id
    persist()
  }
  const attachments = item.photoIds.filter(Boolean)
  if (item.kind === 'report') {
    return store.report({ ...item.payload, ...(attachments.length && { attachments }) }, user)
  }
  const { eventId, action, params } = item.payload
  try {
    return await store.act(eventId, action, { ...params, ...(attachments.length && { attachments }) }, user)
  } catch (e) {
    // 上一次其实已经成功、只是回包丢了：服务端会拒绝重复流转，看一眼最后一步是不是我做的
    const last = store.get('events', eventId)?.history?.at(-1)
    if (e.status === 409 && last?.action === action && last?.actorId === user?.id) return store.get('events', eventId)
    throw e
  }
}

async function flush(force = false) {
  if (state.sending || !user) return
  state.sending = true
  try {
    for (const item of [...state.items]) {
      if (item.state === 'failed') continue
      if (!force && item.nextAt > Date.now()) continue
      item.state = 'sending'
      try {
        const rec = await send(item)
        remove(item.key)
        state.done.unshift({ key: item.key, title: item.title, at: Date.now(), eventId: rec?.id })
        state.done.splice(3)
        // 「已发送」提示显示几秒后消失
        setTimeout(() => (state.done = state.done.filter((d) => d.key !== item.key)), 6000)
      } catch (e) {
        item.tries++
        if (e?.status === 401) {
          // 登录失效：保留，重新登录后继续发
          item.state = 'pending'
          item.error = '登录已失效，重新登录后自动发送'
          persist()
          break
        }
        if (transient(e)) {
          item.state = 'pending'
          item.error = state.online ? `网络不佳，稍后自动重试（${e.message}）` : '没有网络，恢复后自动发送'
          item.nextAt = Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(item.tries, 4))
        } else {
          // 业务错误（无权限、状态已变、参数不对）：重试也没用，交给用户决定
          item.state = 'failed'
          item.error = e.message
        }
        persist()
        // 网络不通时后面的也发不出去，等下一轮
        if (transient(e)) break
      }
    }
  } finally {
    state.sending = false
  }
}

const pendingCount = computed(() => state.items.length)

/** 某条工单是否有还没发出去的动作（界面上禁止重复操作） */
const pendingFor = (eventId) => state.items.find((i) => i.kind === 'act' && i.payload.eventId === eventId) ?? null

export function useOutbox() {
  return { state, pendingCount, init, stop, enqueue, remove, retry, flush, pendingFor }
}
