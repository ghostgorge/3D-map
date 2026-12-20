import { computed, reactive, ref } from 'vue'

import { useDataStore } from '@/composables/useDataStore.js'
import { useCityStore } from '@/composables/useCityStore.js'
import { useAuth } from '@/composables/useAuth.js'
import { STATUSES, STATUS_META, availableActions, isAlarm, isOverdue } from '@/data/workflow.js'
import { DEPT_MAP } from '@/data/org.js'
import { ROLE_ACTIONS } from '@/data/roles.js'

/**
 * 事件处置中心的界面状态（单例）。
 * 数据本身在 useDataStore 的 events 集合里，这里只管：面板开关、筛选、选中、操作中的状态。
 */

const ui = reactive({
  open: false,
  tab: 'active', // active | mine | <status>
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
const { session, can } = useAuth()

/** 当前用户此刻能对这条事件做的动作（状态允许 且 角色允许） */
const myActions = (e) => availableActions(e).filter((a) => can(e, a.id))
/** 当前角色是否有任何工单权限（领导、访客没有） */
const canWork = computed(() => !!ROLE_ACTIONS[session.user?.role]?.length)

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
  const mine = canWork.value ? alarms.value.filter((e) => myActions(e).length).length : 0
  return { ...c, active, overdue, mine }
})

const list = computed(() => {
  const tab = ui.tab
  const pick =
    tab === 'active' ? (e) => e.status !== 'closed' : tab === 'mine' ? (e) => myActions(e).length > 0 : (e) => e.status === tab
  const items = alarms.value.filter(pick)
  return items.sort((a, b) => rank(a) - rank(b) || b.time.localeCompare(a.time))
})

/** 三维场景里要标点的告警：未办结且有位置 */
const markers = computed(() => alarms.value.filter((e) => e.status !== 'closed' && e.pos))

const selected = computed(() => (ui.selectedId ? (data.events.find((e) => e.id === ui.selectedId) ?? null) : null))
const actions = computed(() => (selected.value ? myActions(selected.value) : []))

/** 有可执行的流转、但当前用户不能做时，告诉他为什么、在等谁 */
const actionHint = computed(() => {
  const e = selected.value
  if (!e || actions.value.length || !availableActions(e).length) return ''
  const u = session.user
  if (!u) return '只读浏览：登录后才能处置工单'
  if (!canWork.value) return '当前账号为只读角色，可查看处置进度，不能操作工单'
  const dept = DEPT_MAP[e.dept]?.name ?? e.dept
  if (['dispatched', 'processing'].includes(e.status)) {
    return u.role === 'handler' ? `该工单派给了「${dept}」，只有该部门的处置员可以操作` : `等待「${dept}」处置员${e.status === 'dispatched' ? '签收' : '处置并提交'}`
  }
  return e.status === 'reviewing' ? '等待指挥中心值班员核查' : '等待指挥中心值班员派单'
})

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
    await dataAct(ui.selectedId, action, params, session.user)
    return true
  } catch (e) {
    ui.error = e.message
    return false
  } finally {
    ui.busy = false
  }
}

export function useIncidents() {
  return { ui, now, counts, list, markers, selected, actions, actionHint, canWork, STATUS_META, openPanel, closePanel, select, flyTo, backToList, act }
}
