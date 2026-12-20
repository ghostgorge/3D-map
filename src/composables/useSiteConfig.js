import { reactive } from 'vue'

import { CITY_PKG, DISTRICTS, DISTRICT_MAP, LANDMARKS, LAYERS, districtAt } from '@/data/city.js'

// 城市包里地标的结构性字段（专门模型、hero、高德检索词、口头叫法）不在配置后台里编辑，
// 合并配置后按 id 从城市包补回来，否则 hero 地标会退化成通用塔楼、也不再参与高德校准
const PKG_FIELDS = ['model', 'hero', 'amapQuery', 'aliases']
const PKG_LANDMARK = Object.fromEntries(
  CITY_PKG.landmarks.map((l) => [l.id, Object.fromEntries(PKG_FIELDS.filter((k) => l[k] !== undefined).map((k) => [k, l[k]]))]),
)
import { KINDS, mergeKind } from '@/data/siteConfig.js'
import { defaultsFor } from '@/data/siteDefaults.js'

/**
 * 站点配置在前端的落地（阶段 4）。
 *
 * 配置来自快照里的 config 和实时推送的 { type: 'config' }（见 useDataStore）。收到后：
 *   1. 与出厂默认值合并（src/data/siteConfig.js mergeKind）
 *   2. 写回 city.js 的 LANDMARKS / DISTRICTS / LAYERS —— 三维图层在 setup 时直接读这些常量，
 *      这样它们不需要知道配置的存在，没有配置时就是原样的 city.js
 *   3. 刷新给 HUD 用的响应式视图 view.*，并给发生变化的类别的 rev +1
 *
 * rev.landmark 变化时 CityScene 用它做 LandmarkLayer 的 :key 重建（地标是独立的小图层，重建开销可忽略）；
 * 其他类别只改文字和开关，HUD 原地刷新，不动三维几何。
 */

const view = reactive({
  layers: [], // 侧栏图层（含 hidden 的，由使用方过滤）
  districts: [],
  cards: [],
  landmarks: [],
})
const rev = reactive(Object.fromEntries(KINDS.map((k) => [k, 0])))
const state = reactive({ applied: false, items: [] })

const listeners = new Set()
let last = {} // kind -> 生效结果的 JSON，用来判断是否真的变了

const DISTRICT_FIELDS = ['name', 'short', 'intro', 'area', 'population', 'metrics']
const LAYER_FIELDS = ['name', 'desc', 'defaultOn', 'hidden']

function applyKind(kind, merged) {
  switch (kind) {
    case 'landmark': {
      const next = merged.map(({ _source, ...lm }) => ({
        ...PKG_LANDMARK[lm.id],
        ...lm,
        district: lm.district || districtAt(lm.pos[0], lm.pos[1])?.id || null,
        height: lm.height ?? 0.4,
        metrics: lm.metrics ?? [],
        // 后台指定过坐标的，不再被高德 POI 坐标吸附覆盖
        manualPos: _source === 'custom' || (_source === 'override' && overridesHas('landmark', lm.id, 'pos')),
        _source,
      }))
      LANDMARKS.splice(0, LANDMARKS.length, ...next)
      view.landmarks.splice(0, view.landmarks.length, ...next.map((x) => ({ ...x })))
      break
    }
    case 'district':
      for (const d of merged) {
        const target = DISTRICT_MAP[d.id]
        if (!target) continue
        for (const k of DISTRICT_FIELDS) if (d[k] !== undefined) target[k] = structuredClone(d[k])
      }
      view.districts.splice(0, view.districts.length, ...DISTRICTS.map((d) => ({ ...d })))
      break
    case 'layer':
      for (const l of merged) {
        const target = LAYERS.find((x) => x.id === l.id)
        if (target) for (const k of LAYER_FIELDS) target[k] = l[k]
      }
      view.layers.splice(0, view.layers.length, ...LAYERS.map((l) => ({ ...l })))
      break
    case 'card':
      view.cards.splice(0, view.cards.length, ...merged)
      break
  }
}

function overridesHas(kind, id, field) {
  const o = state.items.find((i) => i.kind === kind && i.id === id)
  return !!o && !o.deleted && o.data?.[field] !== undefined
}

/** 应用一份配置（{ items }）。重复应用同一份是空操作 */
function apply(config) {
  const items = Array.isArray(config?.items) ? config.items : []
  state.items = items
  const changed = []
  for (const kind of KINDS) {
    let merged
    try {
      merged = mergeKind(kind, defaultsFor(kind), items)
    } catch (e) {
      // 配置有问题时宁可用默认值，也不能让大屏起不来
      console.warn(`[config] ${kind} 配置无效，使用默认值：${e.message}`)
      merged = mergeKind(kind, defaultsFor(kind), [])
    }
    const key = JSON.stringify(merged)
    if (last[kind] === key) continue
    last[kind] = key
    applyKind(kind, merged)
    changed.push(kind)
  }
  const first = !state.applied
  state.applied = true
  for (const kind of changed) rev[kind]++
  if (changed.length) for (const fn of listeners) fn(changed, { first })
}

/** 订阅配置变化：fn(changedKinds, { first }) */
function onChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// 没有任何配置来源时（如后端离线用兜底数据）也要有一份默认视图
apply({ items: [] })
state.applied = false

if (typeof window !== 'undefined') window.__siteConfig = { view, rev, state }

export function useSiteConfig() {
  return { view, rev, state, apply, onChange }
}
