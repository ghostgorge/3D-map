import { reactive, readonly } from 'vue'
import { ADCODE, fetchDistrict, fetchPlaces, hasAmapKey } from './amap.js'
import { ringMetrics, ringToScene, simplify } from './projection.js'
import { rasterVoronoi } from './voronoi.js'
import { CITY_PKG } from '@/data/city.js'

/**
 * 高德 GIS 数据接入（全局单例）
 *
 * 官方确实提供的：
 *   · 当前城市真实行政边界多边形（东昌府区实测 960 个点）
 *   · 23 个下辖街道/镇的真实中心点
 *   · 地标 POI 的真实经纬度
 *
 * 官方不提供的：
 *   · 街道级边界 —— DistrictSearch 在 street 级别 boundaries 为空，
 *     且所有下级 adcode 都继承父级 371502，无法逐个再查。
 *     街道范围因此用泰森多边形近似，并在界面标注 approx，不冒充官方数据。
 *
 * 没有 Key、请求失败或超时时 status 变为 'fallback'，
 * 页面继续用内置程序化布局，不会白屏。
 */

const state = reactive({
  status: hasAmapKey() ? 'idle' : 'nokey', // idle | loading | ready | fallback | nokey
  message: hasAmapKey() ? '未接入' : '未配置 Key',
  adcode: ADCODE,
  name: '',
  /** 区界（场景坐标，可能多环） */
  boundary: [],
  /** 区界最大环，用于栅格化与包含判断 */
  mainRing: [],
  /** 区界统计 */
  metrics: null,
  /** 街道/镇：{ name, center:[x,z], lngLat, areaKm2Approx, urban } */
  streets: [],
  /** 泰森近似网格：{ cells:[{x,z,site}], step } */
  partition: null,
  /** 真实 POI：id -> { name, lngLat, scene:[x,z], address } */
  places: {},
  urbanCount: 0,
  /** 街道范围是推算而非官方边界 —— 界面必须如实标注 */
  streetsAreApprox: true,
})

/** 城市三维模型覆盖的半径（场景单位）。超出的街道只做标注，不参与下钻。 */
const URBAN_RADIUS = CITY_PKG.urbanRadius

let started = false

/**
 * 需要用真实坐标校准的地标：城市包里每个地标的 amapQuery（高德检索关键字）。
 *
 * ⚠ 关键字必须能唯一命中那个地标本体，否则 LandmarkLayer 的 15 单位吸附阈值
 * 会把地标拉到同名的别处去（例子见 docs/CITY-PACKAGE.md「amapQuery」）。
 * 没有 amapQuery 的地标（如平台演示节点）不参与校准。
 */
const PLACE_QUERIES = Object.fromEntries(CITY_PKG.landmarks.filter((l) => l.amapQuery).map((l) => [l.id, l.amapQuery]))

export async function initGis() {
  if (started) return
  if (!hasAmapKey()) {
    state.status = 'nokey'
    state.message = '未配置 Key · 用内置布局'
    return
  }
  started = true
  state.status = 'loading'
  state.message = '正在接入高德 GIS…'

  let district = null
  try {
    district = await fetchDistrict(ADCODE)
  } catch (e) {
    console.warn('[GIS] 行政区划请求失败', e)
  }

  if (!district?.boundaries?.length) {
    state.status = 'fallback'
    state.message = '高德数据不可用 · 已回退内置布局'
    return
  }

  /* ---------- 区界 ---------- */
  state.name = district.name
  state.boundary = district.boundaries.map((ring) => simplify(ringToScene(ring), 0.3))
  state.mainRing = state.boundary.reduce((a, b) => (b.length > a.length ? b : a), state.boundary[0])
  state.metrics = ringMetrics(state.mainRing)

  /* ---------- 街道中心点 ---------- */
  const sites = district.children.map((c) => {
    const scene = ringToScene([c.center])[0]
    return { name: c.name, level: c.level, lngLat: c.center, center: scene }
  })

  /* ---------- 泰森多边形近似 ---------- */
  const partition = rasterVoronoi(state.mainRing, sites, 6)
  state.partition = partition

  state.streets = sites.map((s, i) => ({
    ...s,
    areaKm2Approx: partition.areas?.[i] ?? 0,
    urban: Math.hypot(s.center[0], s.center[1]) < URBAN_RADIUS,
  }))
  state.urbanCount = state.streets.filter((s) => s.urban).length

  state.status = 'ready'
  state.message = `已接入 · ${state.name} · ${state.streets.length} 个街道/镇`

  /* ---------- POI 真实坐标 ----------
   * 一起发会撞上高德的 QPS 限制（10 个并发实测只回来 3 个），
   * 所以限流成 2 路并发 + 每次间隔 220ms，慢一点但结果完整。
   * 全程失败也不影响主流程，地标会保留手工标定的坐标。 */
  const entries = Object.entries(PLACE_QUERIES)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  let cursor = 0
  async function worker() {
    while (cursor < entries.length) {
      const [id, keyword] = entries[cursor++]
      try {
        const list = await fetchPlaces(keyword, 1)
        if (list?.length) {
          const p = list[0]
          state.places[id] = {
            name: p.name,
            address: p.address,
            lngLat: p.lngLat,
            scene: ringToScene([p.lngLat])[0],
          }
        }
      } catch {
        /* 单个 POI 失败可以忽略 */
      }
      await sleep(220)
    }
  }
  await Promise.all([worker(), worker()])

  const n = Object.keys(state.places).length
  if (n) state.message = `已接入 · ${state.name} · ${state.streets.length} 街道 · ${n} POI`
}

export function useGisCity() {
  return { gis: state, initGis }
}

export const gisState = readonly(state)
