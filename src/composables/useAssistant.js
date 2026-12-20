import { reactive } from 'vue'

import { LANDMARKS } from '@/data/city.js'
import { assistantApi } from '@/data-source/assistantApi.js'
import { landmarkEntity, useCityStore } from '@/composables/useCityStore.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { useIncidents } from '@/composables/useIncidents.js'
import { useSiteConfig } from '@/composables/useSiteConfig.js'

/**
 * AI 城市助手（阶段 5）的前端状态。
 *
 * 一句话 = 一次请求：服务端跑完整个工具循环，返回回复文字和一组「动作」，
 * 这里只负责把动作落到大屏上 —— 镜头飞行、图层开关都复用已有的 store 方法，助手不另起一套。
 */
const city = useCityStore()
const incidents = useIncidents()
const dataStore = useDataStore()
const site = useSiteConfig()

const ui = reactive({
  open: false,
  busy: false,
  status: null, // { enabled, mode: claude|offline|off, model?, suggestions }
  conversationId: null,
  messages: [], // { role: user|assistant|error, text, actions?, tools?, brief? }
  input: '',
})

let seq = 0
const push = (m) => ui.messages.push({ id: ++seq, ...m })

async function loadStatus() {
  try {
    ui.status = await assistantApi.status()
  } catch (e) {
    ui.status = { enabled: false, mode: 'off', error: e.message, suggestions: [] }
  }
}

function openPanel() {
  ui.open = true
  if (!ui.status) loadStatus()
}
function closePanel() {
  ui.open = false
}

/** 当前画面，随消息带给服务端，帮助模型理解「这里」「刚才那个」 */
function viewContext() {
  const s = city.state
  return {
    level: s.level,
    district: s.activeDistrict,
    selected: s.selected?.name ? String(s.selected.name).slice(0, 120) : null,
    layers: Object.entries(s.layers)
      .filter(([, on]) => on)
      .map(([id]) => id),
  }
}

/** mock 模式在浏览器里执行工具，需要和服务端同样形状的上下文 */
function localContext() {
  return {
    landmarks: site.view.landmarks,
    districts: site.view.districts,
    layers: site.view.layers,
    cards: site.view.cards,
    events: dataStore.data.events,
    metrics: dataStore.data.metrics,
    now: Date.now(),
  }
}

function layerById(id) {
  return site.view.layers.find((l) => l.id === id)
}

/** 把服务端返回的动作落到大屏 */
function runActions(actions = []) {
  for (const a of actions) {
    if (a.type === 'fly_to') {
      if (a.target_type === 'city') city.backToCity()
      else if (a.target_type === 'district') city.enterDistrict(a.id)
      else if (a.target_type === 'alarm') incidents.select(a.id)
      else if (a.target_type === 'landmark') {
        const lm = LANDMARKS.find((x) => x.id === a.id)
        if (!lm) continue
        // 地标所在的功能图层关着时顺手打开，否则飞过去看不到标签
        if (lm.layer && city.state.layers[lm.layer] === false && !layerById(lm.layer)?.hidden) city.setLayer(lm.layer, true)
        if (incidents.ui.open) incidents.closePanel()
        city.selectEntity(landmarkEntity(lm))
      }
    } else if (a.type === 'set_layers') {
      // 服务端已校验过；这里再挡一次，防止配置在请求途中变化
      for (const id of a.show ?? []) if (!layerById(id)?.hidden) city.setLayer(id, true)
      for (const id of a.hide ?? []) if (!layerById(id)?.always) city.setLayer(id, false)
    }
  }
}

async function send(text = ui.input) {
  const message = String(text ?? '').trim().slice(0, 500)
  if (!message || ui.busy) return
  ui.input = ''
  push({ role: 'user', text: message })
  ui.busy = true
  try {
    let res
    try {
      res = await assistantApi.chat({ message, view: viewContext(), ...(ui.conversationId && { conversationId: ui.conversationId }) }, localContext())
    } catch (e) {
      // 对话太长：自动开新对话重发一次
      if (e.code !== 'conversation_full') throw e
      ui.conversationId = null
      push({ role: 'note', text: '对话较长，已开始新对话' })
      res = await assistantApi.chat({ message, view: viewContext() }, localContext())
    }
    ui.conversationId = res.conversationId
    if (ui.status && res.mode && ui.status.mode !== res.mode) ui.status = { ...ui.status, mode: res.mode }
    runActions(res.actions)
    push({ role: 'assistant', text: res.reply, actions: res.actions ?? [], tools: res.tools ?? [], brief: res.actions?.some((a) => a.type === 'brief') })
  } catch (e) {
    push({ role: 'error', text: e.message || '请求失败' })
  } finally {
    ui.busy = false
  }
}

async function newConversation() {
  const id = ui.conversationId
  ui.conversationId = null
  ui.messages = []
  if (id) assistantApi.reset(id).catch(() => {})
}

// 调试与端到端测试用（与 __siteConfig、__data 一样）
if (typeof window !== 'undefined') window.__assistant = { ui }

export function useAssistant() {
  return { ui, openPanel, closePanel, send, newConversation, loadStatus, runActions }
}
