<script setup>
/**
 * 左侧栏：功能模块图层控制 + 片区（层级 2）导航 + 客流趋势
 */
import { computed } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'
import { generateBuildings, LAYER_GROUPS } from '@/data/city.js'
import { useGisCity } from '@/gis/useGisCity.js'

const { state, layers, districts, toggleLayer, enterDistrict } = useCityStore()
const { gis } = useGisCity()

/** 图层按分组归拢，否则侧栏读不过来。后台「停用」的图层不出现（见 useSiteConfig） */
const visibleLayers = computed(() => layers.filter((l) => !l.hidden))
const grouped = computed(() =>
  LAYER_GROUPS.map((g) => ({
    ...g,
    items: visibleLayers.value.filter((l) => l.group === g.id),
  })).filter((g) => g.items.length),
)

const gisTone = computed(
  () => ({ ready: 'ok', loading: 'wait', fallback: 'bad', nokey: 'bad', idle: 'wait' })[gis.status],
)

// 各片区建筑数量（用于列表里的密度条）
const counts = (() => {
  const g = generateBuildings()
  const out = {}
  let max = 0
  for (const d of districts) {
    out[d.id] = g[d.id]?.length ?? 0
    max = Math.max(max, out[d.id])
  }
  return { out, max }
})()

const activeLayerCount = computed(() => visibleLayers.value.filter((l) => state.layers[l.id]).length)

// 近 12 小时客流趋势（确定性伪数据）
const trend = Array.from({ length: 12 }, (_, i) => {
  const h = (i + 8) % 24
  // 双峰：上午 10 点、下午 15 点
  const v = 30 + 55 * Math.exp(-((h - 10) ** 2) / 9) + 68 * Math.exp(-((h - 15) ** 2) / 12)
  return { h, v: Math.round(v) }
})
const trendMax = Math.max(...trend.map((t) => t.v))
</script>

<template>
  <aside>
    <!-- ============ 功能模块图层 ============ -->
    <section class="panel">
      <div class="panel-title">
        功能模块图层
        <span class="en">{{ activeLayerCount }}/{{ visibleLayers.length }} LAYERS</span>
      </div>
      <div v-for="g in grouped" :key="g.id" class="layer-group">
        <div class="group-head">
          <span>{{ g.name }}</span>
          <i>{{ g.en }}</i>
        </div>
        <div class="layer-list">
          <div
            v-for="l in g.items"
            :key="l.id"
            class="layer-item"
            :class="{ on: state.layers[l.id], locked: l.always }"
            :style="{ color: l.color }"
            :title="l.always ? '基础底座，不可关闭' : l.hint || l.desc"
            @click="toggleLayer(l.id)"
          >
            <div class="ic">{{ l.icon }}</div>
            <div class="tx">
              <div class="nm">{{ l.name }}</div>
              <div class="ds">{{ l.desc }}</div>
            </div>
            <div class="sw" />
          </div>
        </div>
      </div>

      <!-- GIS 接入状态 -->
      <div class="gis-status" :class="gisTone">
        <em />
        <span>高德 GIS</span>
        <b>{{ gis.message }}</b>
      </div>
      <p v-if="gis.status === 'ready'" class="gis-note">
        区界与街道中心点为高德官方数据；街道范围为泰森多边形<b>近似</b>，
        因高德在街道级不提供边界多边形。
      </p>
    </section>

    <!-- ============ 片区导航（层级 2） ============ -->
    <section class="panel">
      <div class="panel-title">
        片区下钻导航
        <span class="en">LEVEL 2 · DISTRICTS</span>
      </div>
      <div class="dist-list">
        <div
          v-for="d in districts"
          :key="d.id"
          class="dist-item"
          :class="{ on: state.activeDistrict === d.id }"
          :style="{ borderLeftColor: d.color, color: d.color }"
          @click="enterDistrict(d.id)"
        >
          <div class="row1">
            <span class="nm">{{ d.name }}</span>
            <span class="ar">{{ d.area }}</span>
          </div>
          <div class="row2">
            <span>人口 {{ d.population }}</span>
            <span>建筑 {{ counts.out[d.id].toLocaleString('en-US') }} 栋</span>
          </div>
          <div class="dist-bar">
            <i :style="{ width: (counts.out[d.id] / counts.max) * 100 + '%' }" />
          </div>
        </div>
      </div>
    </section>

    <!-- ============ 客流趋势 ============ -->
    <section class="panel">
      <div class="panel-title">
        景区客流趋势
        <span class="en">VISITOR FLOW · 12H</span>
      </div>
      <div class="spark">
        <i v-for="t in trend" :key="t.h" :style="{ height: (t.v / trendMax) * 100 + '%' }" />
      </div>
      <div class="spark-x">
        <span v-for="t in trend.filter((_, i) => i % 3 === 0)" :key="t.h">{{ t.h }}:00</span>
      </div>
    </section>
  </aside>
</template>
