import { computed, reactive, readonly } from 'vue'
import { DISTRICT_MAP, LAYERS } from '@/data/city.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { useSiteConfig } from '@/composables/useSiteConfig.js'

const dataStore = useDataStore()
// 图层名称、默认开关、片区介绍等来自配置后台（阶段 4），没有配置时就是 city.js 的默认值
const site = useSiteConfig()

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
  layers: Object.fromEntries(site.view.layers.map((l) => [l.id, initialOn(l)])),
  autoRotate: true,
  nightMode: true,
  clock: 0,
  fps: 60,
  // 顶部实时指标：直接引用数据层的 metrics，来源由 VITE_DATA_SOURCE 决定
  live: dataStore.data.metrics,
})

function initialOn(l) {
  return !l.hidden && (l.always || !!l.defaultOn)
}

/**
 * 配置变化时同步图层开关：
 *   首次拿到配置（启动时）→ 全部按「默认开启」重置
 *   之后（管理员在后台改了）→ 只处理「停用」：停用的立即关掉，恢复的回到默认状态；
 *     「默认开启」只影响下次打开大屏，不去拨动值班员手上正在看的开关
 */
const hiddenIds = () => new Set(site.view.layers.filter((l) => l.hidden).map((l) => l.id))
let hiddenBefore = hiddenIds()
site.onChange((kinds, { first }) => {
  if (!kinds.includes('layer')) return
  for (const l of site.view.layers) {
    const was = state.layers[l.id]
    if (first) state.layers[l.id] = initialOn(l)
    else if (l.hidden) state.layers[l.id] = false
    else if (was === false && hiddenBefore.has(l.id)) state.layers[l.id] = initialOn(l)
  }
  hiddenBefore = hiddenIds()
})

/* ---------------- actions ---------------- */

function toggleLayer(id) {
  const layer = LAYERS.find((l) => l.id === id)
  if (layer?.always || layer?.hidden) return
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

// 取响应式视图里的片区：后台改了介绍、指标，右侧栏立即刷新
const activeDistrictObj = computed(() =>
  state.activeDistrict ? (site.view.districts.find((d) => d.id === state.activeDistrict) ?? null) : null,
)

const breadcrumb = computed(() => {
  const crumbs = [{ label: '东昌府区 · 全域', action: backToCity }]
  if (state.activeDistrict) {
    const d = activeDistrictObj.value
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
  // 事件点位多在密集城区：拉高、拉远一些俯看，标记才不会被周围楼宇挡住
  if (state.level === 'entity' && state.selected?.kind === 'incident' && state.selected.pos) {
    const [x, z] = state.selected.pos
    return { pos: [x + 20, 44, z + 32], target: [x, 3, z] }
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

/* ---------------- 数据流（见 useDataStore / src/data-source） ---------------- */
const startFeed = () => dataStore.start()
const stopFeed = () => dataStore.stop()

export function useCityStore() {
  return {
    state,
    // 响应式视图（见 useSiteConfig）。图层里含「停用」的，由界面过滤
    layers: site.view.layers,
    districts: site.view.districts,
    landmarks: site.view.landmarks,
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

/** 地标 → 选中对象（点击标签、AI 助手 fly_to 共用） */
export function landmarkEntity(lm) {
  return {
    kind: 'landmark',
    id: lm.id,
    name: lm.name,
    en: lm.en,
    sub: lm.tag,
    tag: lm.tag,
    desc: lm.desc,
    metrics: lm.metrics,
    district: lm.district,
    pos: lm.pos,
    height: (lm.modelH ?? lm.height * 4) / 3.4,
    layer: lm.layer,
  }
}

export const cityState = readonly(state)
