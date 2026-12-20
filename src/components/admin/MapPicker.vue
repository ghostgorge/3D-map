<script setup>
/**
 * 配置后台的二维底图：区界、水面、岛屿、河道、路网、片区范围、地标点位（都来自城市包）。
 * 用 SVG 画，不依赖 WebGL / 高德，任何电脑都能打开。坐标系与三维场景一致（x 向东，z 向南，1 单位 = 50 米）。
 *
 *   滚轮 / 双指缩放、拖拽平移；点一下（没拖动）= 选点
 *   pickable 时点击发出 pick([x, z])；否则点到地标发出 select(id)
 *   移动端巡查（阶段 7）也用它做离线底图：markers 画事件点，center 设初始视野
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import { BOUNDARY, ROADS, WATER } from '@/data/city.js'
import { LANDMARK_LAYERS } from '@/data/siteConfig.js'
import { sceneToLngLat } from '@/gis/projection.js'
import { TILE_CONFIG, tilesForView } from '@/gis/tiles.js'

const props = defineProps({
  landmarks: { type: Array, default: () => [] },
  districts: { type: Array, default: () => [] },
  selectedId: { type: String, default: null },
  // 正在编辑的点位（还没保存的位置），画成十字准星
  draftPos: { type: Array, default: null },
  pickable: { type: Boolean, default: false },
  highlightDistrict: { type: String, default: null },
  // 额外的点：[{ id, pos: [x, z], color, label? }]（移动端的工单位置、我的位置）
  markers: { type: Array, default: () => [] },
  // 初始视野中心与宽度（场景单位）；不给时用全部片区的范围
  center: { type: Array, default: null },
  span: { type: Number, default: 60 },
  showLegend: { type: Boolean, default: true },
})
const emit = defineEmits(['pick', 'select'])

const LAYER_COLOR = { tourism: '#ff8a4c', buildings: '#4ea8ff', traffic: '#ffd35c', network: '#00e5ff' }

const svg = ref(null)
const px = ref(800) // SVG 实际像素宽度，用来让点和字保持固定屏幕大小
const view = reactive({ x: -80, y: -110, w: 240, h: 170 })
const unit = computed(() => view.w / px.value)

// 可选的内网栅格瓦片底图（VITE_TILE_URL，见 src/gis/tiles.js）；默认不配置，只画矢量
const tiles = computed(() => tilesForView(view, px.value))

const pts = (ring) => ring.map((p) => p.join(',')).join(' ')
const boundaries = BOUNDARY.map(pts)
const lakes = WATER.areas.map((a) => pts(a.ring))
// 护城河型岛屿（如古城）画成实心暖色块，普通小岛只画轮廓
const moats = WATER.islands.filter((i) => i.outline === 'moat').map((i) => pts(i.ring))
const islets = WATER.islands.filter((i) => i.outline !== 'moat').map((i) => pts(i.ring))
const rivers = WATER.rivers.map((r) => ({ d: pts(r.pts), w: Math.max(1.2, r.width) }))
const roads = ROADS.map((r) => ({ id: r.id, d: pts(r.pts), major: r.cls === 'ring' || r.cls === 'arterial' }))

let ro = null
onMounted(() => {
  ro = new ResizeObserver(([e]) => {
    const { width, height } = e.contentRect
    if (!width || !height) return
    px.value = width
    // 保持比例：高度跟着容器
    view.h = view.w * (height / width)
  })
  ro.observe(svg.value)
  if (props.center) {
    const rect = svg.value.getBoundingClientRect()
    view.w = props.span
    view.h = rect.width ? view.w * (rect.height / rect.width) : view.w
    view.x = props.center[0] - view.w / 2
    view.y = props.center[1] - view.h / 2
  } else if (props.districts.length) {
    // 初始视野：所有片区的范围
    const b = props.districts.reduce(
      (a, d) => ({
        minX: Math.min(a.minX, d.bounds.minX),
        maxX: Math.max(a.maxX, d.bounds.maxX),
        minZ: Math.min(a.minZ, d.bounds.minZ),
        maxZ: Math.max(a.maxZ, d.bounds.maxZ),
      }),
      { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity },
    )
    const pad = 12
    view.x = b.minX - pad
    view.y = b.minZ - pad
    view.w = b.maxX - b.minX + pad * 2
    const rect = svg.value.getBoundingClientRect()
    view.h = rect.width ? view.w * (rect.height / rect.width) : b.maxZ - b.minZ + pad * 2
  }
})
onBeforeUnmount(() => ro?.disconnect())

/** 屏幕坐标 → 场景坐标 */
function toScene(e) {
  const r = svg.value.getBoundingClientRect()
  return [view.x + ((e.clientX - r.left) / r.width) * view.w, view.y + ((e.clientY - r.top) / r.height) * view.h]
}

const cursor = ref(null)
let drag = null
// 触屏双指缩放：记录按下的指针
const touches = new Map()
let pinch = null

function onDown(e) {
  if (e.button !== 0) return
  svg.value.setPointerCapture(e.pointerId)
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (touches.size === 2) {
    const [a, b] = [...touches.values()]
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), w: view.w }
    drag = null
    return
  }
  drag = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false }
}
function onMove(e) {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pinch && touches.size === 2) {
    const [a, b] = [...touches.values()]
    const mid = { clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 }
    zoomAt(mid, pinch.w * (pinch.d / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))) / view.w)
    return
  }
  if (e.pointerType === 'mouse') cursor.value = toScene(e)
  if (!drag) return
  const dx = e.clientX - drag.sx
  const dy = e.clientY - drag.sy
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  drag.moved = true
  const r = svg.value.getBoundingClientRect()
  view.x = drag.vx - (dx / r.width) * view.w
  view.y = drag.vy - (dy / r.height) * view.h
}
function onUp(e) {
  touches.delete(e.pointerId)
  if (pinch) {
    // 双指松开一指：不当成点击
    if (touches.size < 2) pinch = null
    drag = null
    return
  }
  if (!drag) return
  const click = !drag.moved && e.type !== 'pointercancel'
  drag = null
  if (!click) return
  const [x, z] = toScene(e)
  if (props.pickable) return emit('pick', [round(x), round(z)])
  // 非选点模式：点到附近的地标就选中它
  const hit = props.landmarks
    .map((l) => ({ l, d: Math.hypot(l.pos[0] - x, l.pos[1] - z) }))
    .sort((a, b) => a.d - b.d)[0]
  if (hit && hit.d < 10 * unit.value) emit('select', hit.l.id)
}
function onWheel(e) {
  zoomAt(e, Math.exp(e.deltaY * 0.0015))
}
/** 以屏幕上某点为中心缩放 k 倍（k > 1 缩小） */
function zoomAt(e, k) {
  const [cx, cz] = toScene(e)
  const w = Math.min(600, Math.max(8, view.w * k))
  const s = w / view.w
  view.x = cx - (cx - view.x) * s
  view.y = cz - (cz - view.y) * s
  view.w = w
  view.h *= s
}

const round = (n) => Math.round(n * 100) / 100

/** 把视野移到某个点（选中地标时用） */
function focus([x, z]) {
  if (x < view.x || x > view.x + view.w || z < view.y || z > view.y + view.h) {
    view.x = x - view.w / 2
    view.y = z - view.h / 2
  }
}
/** 把视野中心移到某个点（移动端「回到我的位置」） */
function centerOn([x, z]) {
  view.x = x - view.w / 2
  view.y = z - view.h / 2
}
defineExpose({ focus, centerOn })

const readout = computed(() => {
  if (!cursor.value) return ''
  const [x, z] = cursor.value
  const [lng, lat] = sceneToLngLat(x, z)
  return `x ${x.toFixed(2)}  z ${z.toFixed(2)}  ·  ${lng.toFixed(6)}, ${lat.toFixed(6)}`
})
</script>

<template>
  <div class="map" :class="{ pickable }">
    <svg
      ref="svg"
      :viewBox="`${view.x} ${view.y} ${view.w} ${view.h}`"
      preserveAspectRatio="xMidYMid meet"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @pointerleave="cursor = null"
      @wheel.prevent="onWheel"
    >
      <!-- 栅格瓦片底图（可选） -->
      <image
        v-for="t in tiles"
        :key="t.key"
        :href="t.href"
        :x="t.x"
        :y="t.y"
        :width="t.w"
        :height="t.h"
        preserveAspectRatio="none"
        :opacity="TILE_CONFIG.opacity"
      />

      <!-- 片区范围 -->
      <g v-for="d in districts" :key="d.id">
        <rect
          :x="d.bounds.minX"
          :y="d.bounds.minZ"
          :width="d.bounds.maxX - d.bounds.minX"
          :height="d.bounds.maxZ - d.bounds.minZ"
          :fill="d.color"
          :fill-opacity="highlightDistrict === d.id ? 0.16 : 0.035"
          :stroke="d.color"
          :stroke-opacity="highlightDistrict === d.id ? 0.9 : 0.35"
          :stroke-width="(highlightDistrict === d.id ? 2 : 1) * unit"
          :stroke-dasharray="`${4 * unit} ${3 * unit}`"
        />
        <text :x="d.bounds.minX + 3 * unit" :y="d.bounds.minZ + 13 * unit" :font-size="11 * unit" :fill="d.color" fill-opacity="0.7">
          {{ d.short }}
        </text>
      </g>

      <!-- 路网 -->
      <polyline
        v-for="r in roads"
        :key="r.id"
        :points="r.d"
        fill="none"
        stroke="#3fd0ff"
        :stroke-opacity="r.major ? 0.45 : 0.22"
        :stroke-width="(r.major ? 1.6 : 0.9) * unit"
      />
      <!-- 水系 -->
      <polygon v-for="(p, i) in boundaries" :key="'b' + i" :points="p" fill="none" stroke="#5fe0ff" stroke-opacity="0.35" stroke-dasharray="4 3" :stroke-width="1 * unit" />
      <polyline v-for="(r, i) in rivers" :key="'r' + i" :points="r.d" fill="none" stroke="#2ea7ff" stroke-opacity="0.8" :stroke-width="r.w * unit" />
      <polygon v-for="(p, i) in lakes" :key="'l' + i" :points="p" fill="#0b4a78" fill-opacity="0.75" stroke="#2ea7ff" :stroke-width="1 * unit" />
      <polygon v-for="(p, i) in moats" :key="'m' + i" :points="p" fill="#3a2a12" fill-opacity="0.85" stroke="#ffb454" :stroke-width="1 * unit" />
      <polygon v-for="(p, i) in islets" :key="'i' + i" :points="p" fill="#123" stroke="#2ea7ff" stroke-opacity="0.4" :stroke-width="0.6 * unit" />

      <!-- 地标 -->
      <g
        v-for="l in landmarks"
        :key="l.id"
        class="lm"
        :class="{ on: l.id === selectedId, hidden: l._hidden }"
        :transform="`translate(${l.pos[0]} ${l.pos[1]})`"
      >
        <circle :r="(l.id === selectedId ? 6 : 4) * unit" :fill="LAYER_COLOR[l.layer] ?? '#00e5ff'" :stroke="l.id === selectedId ? '#fff' : '#001018'" :stroke-width="1.2 * unit" />
        <text :x="7 * unit" :y="4 * unit" :font-size="(l.id === selectedId ? 12 : 10.5) * unit">{{ l.name }}</text>
      </g>

      <!-- 额外的点（移动端：工单、我的位置） -->
      <g v-for="m in markers" :key="m.id" class="mk" :transform="`translate(${m.pos[0]} ${m.pos[1]})`">
        <circle v-if="m.ring" :r="m.ring" :fill="m.color" fill-opacity="0.12" :stroke="m.color" stroke-opacity="0.5" :stroke-width="1 * unit" />
        <circle :r="(m.size ?? 5) * unit" :fill="m.color" stroke="#fff" :stroke-width="1.5 * unit" />
        <text v-if="m.label" :x="8 * unit" :y="4 * unit" :font-size="11 * unit">{{ m.label }}</text>
      </g>

      <!-- 正在编辑的位置 -->
      <g v-if="draftPos" :transform="`translate(${draftPos[0]} ${draftPos[1]})`" class="draft">
        <circle :r="9 * unit" fill="none" stroke="#fff" :stroke-width="1.5 * unit" />
        <line :x1="-14 * unit" :x2="14 * unit" y1="0" y2="0" stroke="#fff" :stroke-width="1 * unit" />
        <line :y1="-14 * unit" :y2="14 * unit" x1="0" x2="0" stroke="#fff" :stroke-width="1 * unit" />
      </g>
    </svg>

    <div v-if="showLegend" class="map-legend">
      <span v-for="(name, id) in LANDMARK_LAYERS" :key="id"><i :style="{ background: LAYER_COLOR[id] }" />{{ name }}</span>
    </div>
    <div class="map-readout">
      <template v-if="pickable"><b>点击地图设置位置</b> · </template>{{ readout || '滚轮 / 双指缩放 · 拖拽平移' }}
    </div>
  </div>
</template>

<style scoped>
.map {
  position: relative;
  height: 100%;
  min-height: 360px;
  background: #020a12;
  border: 1px solid var(--line-soft);
  overflow: hidden;
}
.map svg {
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.map.pickable svg {
  cursor: crosshair;
}
.lm text {
  fill: var(--txt);
  paint-order: stroke;
  stroke: #020a12;
  stroke-width: 0.6;
}
.mk text {
  fill: #fff;
  paint-order: stroke;
  stroke: #020a12;
  stroke-width: 0.6;
}
.lm.on text {
  fill: #fff;
  font-weight: 600;
}
.lm.hidden {
  opacity: 0.3;
}
.map-legend {
  position: absolute;
  left: 8px;
  top: 8px;
  display: flex;
  gap: 10px;
  padding: 4px 8px;
  font-size: 11px;
  color: var(--txt-dim);
  background: rgba(2, 10, 18, 0.8);
}
.map-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 4px;
  border-radius: 50%;
}
.map-readout {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 4px 8px;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11px;
  color: var(--txt-dim);
  background: rgba(2, 10, 18, 0.8);
  pointer-events: none;
}
.map-readout b {
  color: var(--gold);
  font-family: var(--hud-font);
  font-weight: normal;
}
</style>
