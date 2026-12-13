import { computed, reactive, readonly } from 'vue'
import { DISTRICTS, DISTRICT_MAP, LANDMARKS, LAYERS } from '@/data/city.js'
import { createDataSource } from '@/data/sources/index.js'
import { INITIAL_METRICS } from '@/data/sources/mock.js'
import { sanitizeEvent, sanitizeMetrics } from '@/data/sources/schema.js'

/**
 * 全局单例状态：层级导航 + 图层显隐 + 选中对象 + 实时指标。
 *
 * 层级模型（“分层级具体显示”）：
 *   L1 全域总览  city    —— 俯瞰东昌府区全境，只显示片区轮廓与主干骨架
 *   L2 片区详情  district —— 聚焦某片区，建筑起竖、周边淡出
 *   L3 单体详情  entity  —— 聚焦单个建筑 / 地标，弹出详细数据卡
 */

const state = reactive({
  level: 'city', // 'city' | 'district' | 'entity'
  activeDistrict: null, // district id
  selected: null, // { kind: 'landmark'|'building'|'district', ... }
  hovered: null,
  hoverX: 0, // 悬浮提示的屏幕坐标
  hoverY: 0,
  layers: Object.fromEntries(LAYERS.map((l) => [l.id, defaultOn(l.id)])),
  autoRotate: true,
  nightMode: true,
  clock: 0,
  fps: 60,
  // 实时指标：由数据源（模拟 / HTTP / WebSocket）推送，字段见 data/sources/schema.js
  live: { ...INITIAL_METRICS },
  // 城市运行事件流，新的在前，最多 MAX_EVENTS 条
  events: [],
  // 数据链路状态：mock 模拟 · connecting 连接中 · live 实时 · offline 断开
  feed: { source: 'mock', state: 'mock', at: 0, error: '' },
})

function defaultOn(id) {
  return ['terrain', 'gis', 'roads', 'buildings', 'traffic', 'tourism'].includes(id)
}

/* ---------------- actions ---------------- */

function toggleLayer(id) {
  const layer = LAYERS.find((l) => l.id === id)
  if (layer?.always) return
  state.layers[id] = !state.layers[id]
}

function setLayer(id, on) {
  state.layers[id] = on
}

function enterDistrict(id) {
  if (!DISTRICT_MAP[id]) return
  state.activeDistrict = id
  state.level = 'district'
  state.selected = { kind: 'district', id }
  state.autoRotate = false
}

function selectEntity(payload) {
  state.selected = payload
  state.level = 'entity'
  state.autoRotate = false
  if (payload.district) state.activeDistrict = payload.district
}

function backToCity() {
  state.level = 'city'
  state.activeDistrict = null
  state.selected = null
  state.autoRotate = true
}

function back() {
  if (state.level === 'entity') {
    if (state.activeDistrict) {
      state.level = 'district'
      state.selected = { kind: 'district', id: state.activeDistrict }
    } else {
      backToCity()
    }
  } else {
    backToCity()
  }
}

function setHovered(v) {
  state.hovered = v
}

/** 拉到能看见完整行政区界的高度 */
function viewWholeDistrict() {
  state.level = 'gis'
  state.activeDistrict = null
  state.selected = null
  state.autoRotate = false
  state.layers.gis = true
}

/* ---------------- derived ---------------- */

const activeDistrictObj = computed(() =>
  state.activeDistrict ? DISTRICT_MAP[state.activeDistrict] : null,
)

const breadcrumb = computed(() => {
  const crumbs = [{ label: '东昌府区 · 全域', action: backToCity }]
  if (state.activeDistrict) {
    const d = DISTRICT_MAP[state.activeDistrict]
    crumbs.push({ label: d.name, action: () => enterDistrict(d.id) })
  }
  if (state.level === 'entity' && state.selected?.kind !== 'district') {
    crumbs.push({ label: state.selected?.name ?? '单体对象', action: null })
  }
  return crumbs
})

/** 相机目标：根据当前层级返回期望的位置与注视点 */
const cameraGoal = computed(() => {
  // GIS 全域：把整个行政区装进视野（由 BottomBar 触发）
  if (state.level === 'gis') {
    return { pos: [-10, 700, 860], target: [-10, 0, -55] }
  }
  if (state.level === 'entity' && state.selected?.pos) {
    const [x, z] = state.selected.pos
    const h = (state.selected.height ?? 1) * 6 + 12
    return { pos: [x + 14, h, z + 18], target: [x, (state.selected.height ?? 1) * 3, z] }
  }
  if (state.level === 'district' && activeDistrictObj.value) {
    return activeDistrictObj.value.focus
  }
  // 全城视角对准建成区重心而非原点 —— 古城偏在城区西侧，
  // 以光岳楼为中心取景会让一半画面落在东部农田上。
  return { pos: [45, 200, 285], target: [45, 0, -18] }
})

/** 建筑透明度权重：非当前片区在下钻时淡出 */
function districtDim(id) {
  if (state.level === 'city') return 1
  return state.activeDistrict === id ? 1 : 0.22
}

/* ---------------- 实时数据接入 ---------------- */
const MAX_EVENTS = 6
let disconnect = null

/**
 * 连接数据源。默认按环境变量选择（见 data/sources/index.js），测试可传入自定义源。
 * 所有进入 store 的数据都先经过 schema 校验。
 */
function startFeed(source = createDataSource()) {
  if (disconnect) return
  state.feed.source = source.kind
  disconnect = source.connect({
    onMetrics(m) {
      Object.assign(state.live, sanitizeMetrics(m))
    },
    onEvent(e) {
      const evt = sanitizeEvent(e)
      if (!evt) return
      state.events.unshift(evt)
      if (state.events.length > MAX_EVENTS) state.events.length = MAX_EVENTS
    },
    onStatus({ state: s, at, error }) {
      state.feed.state = s
      if (at) state.feed.at = at
      state.feed.error = error ?? ''
    },
  })
}

function stopFeed() {
  disconnect?.()
  disconnect = null
}

export function useCityStore() {
  return {
    state,
    layers: LAYERS,
    districts: DISTRICTS,
    landmarks: LANDMARKS,
    activeDistrictObj,
    breadcrumb,
    cameraGoal,
    districtDim,
    toggleLayer,
    setLayer,
    enterDistrict,
    selectEntity,
    backToCity,
    back,
    setHovered,
    viewWholeDistrict,
    startFeed,
    stopFeed,
  }
}

export const cityState = readonly(state)
