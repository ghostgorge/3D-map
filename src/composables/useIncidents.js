import { computed, reactive, ref } from 'vue'

import { useDataStore } from '@/composables/useDataStore.js'
import { useCityStore } from '@/composables/useCityStore.js'
import { STATUSES, STATUS_META, availableActions, isAlarm, isOverdue } from '@/data/workflow.js'

/**
 * 事件处置中心的界面状态（单例）。
 * 数据本身在 useDataStore 的 events 集合里，这里只管：面板开关、筛选、选中、操作中的状态。
 */

/** 阶段 3 接入登录后改为当前用户 */
export const ACTOR = '值班员（演示）'

const ui = reactive({
  open: false,
  tab: 'active', // active | <status>
  selectedId: null,
  busy: false,
  error: null,
})

// 超时倒计时需要随时间刷新；面板打开时每 15 秒走一次
const now = ref(Date.now())
let ticker = null
function startTicker() {
  if (ticker) return
  now.value = Date.now()
  ticker = setInterval(() => (now.value = Date.now()), 15_000)
}
function stopTicker() {
  clearInterval(ticker)
  ticker = null
}

const { data, act: dataAct } = useDataStore()
const city = useCityStore()

const alarms = computed(() => data.events.filter(isAlarm))

/** 排序：超时 → 紧急 → 时间新 */
function rank(e) {
  return (isOverdue(e, now.value) ? 0 : 2) + (e.level === 'bad' ? 0 : 1)
}

const counts = computed(() => {
  const c = Object.fromEntries(STATUSES.map((s) => [s, 0]))
  let active = 0
  let overdue = 0
  for (const e of alarms.value) {
    c[e.status] = (c[e.status] ?? 0) + 1
    if (e.status !== 'closed') active++
    if (isOverdue(e, now.value)) overdue++
  }
  return { ...c, active, overdue }
})

const list = computed(() => {
  const tab = ui.tab
  const items = alarms.value.filter((e) => (tab === 'active' ? e.status !== 'closed' : e.status === tab))
  return items.sort((a, b) => rank(a) - rank(b) || b.time.localeCompare(a.time))
})

/** 三维场景里要标点的告警：未办结且有位置 */
const markers = computed(() => alarms.value.filter((e) => e.status !== 'closed' && e.pos))

const selected = computed(() => (ui.selectedId ? (data.events.find((e) => e.id === ui.selectedId) ?? null) : null))
const actions = computed(() => (selected.value ? availableActions(selected.value) : []))

function openPanel(tab) {
  ui.open = true
  if (tab) ui.tab = tab
  startTicker()
}

function closePanel() {
  ui.open = false
  ui.selectedId = null
  ui.error = null
  stopTicker()
  if (city.state.selected?.kind === 'incident') city.back()
}

/** 选中一条告警；有位置时镜头飞过去 */
function select(id, { fly = true } = {}) {
  ui.selectedId = id
  ui.error = null
  openPanel()
  const e = data.events.find((x) => x.id === id)
  if (fly && e?.pos) flyTo(e)
}

function flyTo(e) {
  // 不带 metrics：DetailCard 只对带 metrics 的对象弹出，事件详情由处置面板展示
  city.selectEntity({ kind: 'incident', id: e.id, name: e.text, pos: e.pos, height: 1.2 })
}

function backToList() {
  ui.selectedId = null
  ui.error = null
  if (city.state.selected?.kind === 'incident') city.back()
}

async function act(action, params = {}) {
  if (!ui.selectedId || ui.busy) return false
  ui.busy = true
  ui.error = null
  try {
    await dataAct(ui.selectedId, action, { ...params, actor: ACTOR })
    return true
  } catch (e) {
    ui.error = e.message
    return false
  } finally {
    ui.busy = false
  }
}

export function useIncidents() {
  return { ui, now, counts, list, markers, selected, actions, STATUS_META, openPanel, closePanel, select, flyTo, backToList, act }
}
