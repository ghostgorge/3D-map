<script setup>
/**
 * 场景标签层
 * 读取 useLabels 投影出来的屏幕坐标，用普通 DOM 渲染片区标签与地标标签。
 * 片区标签是层级 1 的主要点击入口，地标标签是层级 3 的入口。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { labels } from '@/composables/useLabels.js'
import { useCityStore } from '@/composables/useCityStore.js'

const { state, enterDistrict, selectEntity } = useCityStore()

/**
 * HUD 安全区：左右侧栏与顶/底栏之下的标签会被面板遮住，
 * 与其画一半被裁掉，不如直接隐藏——用户转动视角时它们会自然回到视野中央。
 */
const vw = ref(window.innerWidth)
const vh = ref(window.innerHeight)
const onResize = () => {
  vw.value = window.innerWidth
  vh.value = window.innerHeight
}
onMounted(() => window.addEventListener('resize', onResize))
onUnmounted(() => window.removeEventListener('resize', onResize))

const sideGutter = computed(() => (vw.value > 1500 ? 366 : vw.value > 1200 ? 326 : 296))

const visible = computed(() => {
  const gx = sideGutter.value
  return labels.value.filter((l) => {
    if (l.x < gx || l.x > vw.value - gx) return false
    if (l.y < 92 || l.y > vh.value - 116) return false
    if (l.kind === 'district') return state.level === 'city'
    // 行政区划标签跟随 GIS 图层开关
    if (l.kind === 'street') return state.layers.gis !== false
    // 地标标签跟随其功能图层开关
    return l.data.id === 'guangyue' || state.layers[l.data.layer] !== false
  })
})

function onDistrict(l) {
  enterDistrict(l.data.id)
}

function onStreet(l) {
  const s = l.data
  selectEntity({
    kind: 'street',
    id: `street-${s.index}`,
    name: s.name,
    sub: `街道/镇 · 约 ${s.areaKm2Approx.toFixed(1)} km²`,
    tag: '高德 GIS',
    pos: s.center,
    height: 2,
    desc:
      `${s.name}，中心点坐标 ${s.lngLat[0].toFixed(5)}, ${s.lngLat[1].toFixed(5)}（高德官方数据）。` +
      `面积为泰森多边形近似值 —— 高德在街道级不返回边界多边形，此处按"区界内每个网格归属最近中心点"推算，不是官方行政边界。`,
    metrics: [
      { label: '中心经度', value: s.lngLat[0].toFixed(5) },
      { label: '中心纬度', value: s.lngLat[1].toFixed(5) },
      { label: '近似面积', value: `≈${s.areaKm2Approx.toFixed(1)} km²` },
      { label: '建模覆盖', value: s.urban ? '在建成区内' : '仅标注' },
    ],
  })
}

function onLandmark(l) {
  const lm = l.data
  selectEntity({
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
  })
}
</script>

<template>
  <div class="labels-layer">
    <template v-for="l in visible" :key="l.id">
      <div
        v-if="l.kind === 'district'"
        class="dist-label"
        :style="{
          left: l.x + 'px',
          top: l.y + 'px',
          opacity: l.opacity,
          color: l.data.color,
        }"
        @click.stop="onDistrict(l)"
      >
        {{ l.data.name }}
        <b>{{ l.data.area }} · {{ l.data.population }}人</b>
      </div>

      <div
        v-else-if="l.kind === 'street'"
        class="street-label"
        :style="{ left: l.x + 'px', top: l.y + 'px', opacity: l.opacity, color: l.data.color }"
        @click.stop="onStreet(l)"
      >
        {{ l.data.name }}
        <small>≈{{ l.data.areaKm2Approx.toFixed(0) }} km²</small>
      </div>

      <div
        v-else
        class="poi-label"
        :class="{ on: state.selected?.id === l.data.id }"
        :style="{ left: l.x + 'px', top: l.y + 'px', opacity: l.opacity }"
        @click.stop="onLandmark(l)"
      >
        {{ l.data.name }}
        <small>{{ l.data.tag }}</small>
      </div>
    </template>
  </div>
</template>

<style scoped>
.labels-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 15;
}
.labels-layer > * {
  position: absolute;
  pointer-events: auto;
  will-change: transform;
}
</style>
