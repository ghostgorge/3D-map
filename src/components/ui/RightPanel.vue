<script setup>
/**
 * 右侧栏：随层级切换内容
 *   L1 全域 → 全区综合运行指标 + 用地结构
 *   L2 片区 → 该片区专属指标
 *   L3 单体 → 该对象的关键读数
 * 底部固定一条城市运行事件流。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'
import { buildingTotal } from '@/data/city.js'

const { state, activeDistrictObj } = useCityStore()

const total = buildingTotal()

/* ---------- 指标区 ---------- */
const cityMetrics = computed(() => {
  const l = state.live
  return [
    {
      label: '路网运行效率',
      value: +(100 - (l.congestion - 1) * 26).toFixed(1),
      unit: '%',
      max: 100,
    },
    { label: '公共设施在线率', value: l.online, unit: '%', max: 100 },
    { label: '今日综合能耗', value: l.energy, unit: '万 kWh', max: 8 },
    { label: '景区实时客流', value: l.visitors, unit: '万人次', max: 6 },
    { label: '空气质量指数', value: l.aqi, unit: 'AQI', max: 150 },
    { label: '事件处置率', value: 94.6, unit: '%', max: 100 },
  ]
})

const panel = computed(() => {
  if (state.level === 'entity' && state.selected?.metrics) {
    return { title: state.selected.name, en: 'LEVEL 3 · ENTITY', kind: 'entity' }
  }
  if (activeDistrictObj.value) {
    return { title: activeDistrictObj.value.name, en: 'LEVEL 2 · DISTRICT', kind: 'district' }
  }
  return { title: '全域运行体征', en: 'LEVEL 1 · OVERVIEW', kind: 'city' }
})

const bars = computed(() => {
  if (panel.value.kind === 'district') return activeDistrictObj.value.metrics
  return cityMetrics.value
})

/* ---------- 用地结构环形图 ---------- */
const landUse = [
  { name: '居住用地', v: 34, c: '#00e5ff' },
  { name: '产业用地', v: 26, c: '#b48cff' },
  { name: '公共服务', v: 17, c: '#39f0c3' },
  { name: '水域绿地', v: 15, c: '#7dffb0' },
  { name: '交通设施', v: 8, c: '#ffd35c' },
]
const donutSegs = computed(() => {
  const C = 2 * Math.PI * 34
  let acc = 0
  return landUse.map((s) => {
    const len = (s.v / 100) * C
    const seg = { ...s, dash: `${len} ${C - len}`, offset: -acc }
    acc += len
    return seg
  })
})

/* ---------- 事件流 ---------- */
const TEMPLATES = [
  { lv: '', t: '东昌路与柳园路交叉口信号配时已自动优化' },
  { lv: 'warn', t: '古城楼东大街人流密度达到黄色预警阈值' },
  { lv: '', t: '光岳楼结构健康监测数据回传正常' },
  { lv: 'bad', t: '兴华路 K3+200 监控点位离线，已派单核查' },
  { lv: '', t: '东昌湖水质在线监测：溶解氧 7.8mg/L，达标' },
  { lv: 'warn', t: '南部产业区 PM2.5 小时均值升至 62μg/m³' },
  { lv: '', t: '万达广场地下车库空余车位 428 个' },
  { lv: '', t: '聊城西站进站客流平稳，安检通道全开' },
  { lv: 'warn', t: '东昌 220kV 变电站负荷率 82%，进入重载' },
  { lv: '', t: '运河商务区 5G 基站扩容完成，接入 12 个小区' },
  { lv: '', t: '市人民医院急救车 3 台在途，平均响应 7.4 分钟' },
  { lv: 'bad', t: '二环东路发生轻微追尾，交警 6 分钟到场' },
  { lv: '', t: '山陕会馆消防物联感知设备自检通过' },
  { lv: '', t: '聊城大学片区供热管网压力正常' },
]

const feed = ref([])
let fi = 0
let timer = null

function stamp() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}
function push() {
  const t = TEMPLATES[fi % TEMPLATES.length]
  fi++
  feed.value.unshift({ id: fi, time: stamp(), lv: t.lv, text: t.t })
  if (feed.value.length > 6) feed.value.pop()
}

onMounted(() => {
  for (let i = 0; i < 5; i++) push()
  timer = setInterval(push, 4200)
})
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <aside>
    <!-- ============ 层级指标 ============ -->
    <section class="panel">
      <div class="panel-title">
        {{ panel.title }}
        <span class="en">{{ panel.en }}</span>
      </div>

      <!-- L3 单体：键值卡片 -->
      <template v-if="panel.kind === 'entity'">
        <p style="font-size: 11px; line-height: 1.75; color: var(--txt-dim); margin-bottom: 12px">
          {{ state.selected.desc }}
        </p>
        <div class="kv-grid" style="grid-template-columns: repeat(2, 1fr)">
          <div v-for="m in state.selected.metrics" :key="m.label" class="kv">
            <b>{{ m.value }}</b>
            <span>{{ m.label }}</span>
          </div>
        </div>
      </template>

      <!-- L1 / L2：进度条指标 -->
      <template v-else>
        <p
          v-if="panel.kind === 'district'"
          style="font-size: 11px; line-height: 1.75; color: var(--txt-dim); margin-bottom: 13px"
        >
          {{ activeDistrictObj.intro }}
        </p>
        <div v-for="m in bars" :key="m.label" class="metric">
          <div class="lab">
            <span>{{ m.label }}</span>
            <b
              >{{ m.value }}<i v-if="m.unit">{{ m.unit }}</i></b
            >
          </div>
          <div class="track">
            <i :style="{ width: Math.min(100, (m.value / m.max) * 100) + '%' }" />
          </div>
        </div>
      </template>
    </section>

    <!-- ============ 用地结构 ============ -->
    <section v-if="panel.kind !== 'entity'" class="panel">
      <div class="panel-title">
        建设用地结构
        <span class="en">LAND USE</span>
      </div>
      <div class="donut-row">
        <div class="donut">
          <svg width="84" height="84" viewBox="0 0 84 84">
            <circle
              cx="42"
              cy="42"
              r="34"
              fill="none"
              stroke="rgba(255,255,255,.06)"
              stroke-width="13"
            />
            <circle
              v-for="s in donutSegs"
              :key="s.name"
              cx="42"
              cy="42"
              r="34"
              fill="none"
              :stroke="s.c"
              stroke-width="13"
              :stroke-dasharray="s.dash"
              :stroke-dashoffset="s.offset"
              opacity="0.9"
            />
          </svg>
          <div class="mid">
            <b>{{ (total / 10000).toFixed(1) }}</b>
            <span>万栋建筑</span>
          </div>
        </div>
        <div class="legend">
          <div v-for="s in landUse" :key="s.name" :style="{ color: s.c }">
            <em />
            <span style="color: var(--txt-dim)">{{ s.name }}</span>
            <b>{{ s.v }}%</b>
          </div>
        </div>
      </div>
    </section>

    <!-- ============ 事件流 ============ -->
    <section class="panel">
      <div class="panel-title">
        城市运行事件流
        <span class="en">LIVE EVENTS</span>
      </div>
      <div class="feed">
        <div v-for="f in feed" :key="f.id" class="feed-item" :class="'lv-' + (f.lv || 'ok')">
          <span class="tm2">{{ f.time }}</span>
          <span class="ct">{{ f.text }}</span>
        </div>
      </div>
    </section>
  </aside>
</template>
