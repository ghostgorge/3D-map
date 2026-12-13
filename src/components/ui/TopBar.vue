<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'

const { state } = useCityStore()

const now = ref(new Date())
let t = null
onMounted(() => (t = setInterval(() => (now.value = new Date()), 1000)))
onUnmounted(() => clearInterval(t))

const time = computed(() => now.value.toLocaleTimeString('zh-CN', { hour12: false }))
const date = computed(() => {
  const d = now.value
  const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 星期${week}`
})

const metrics = computed(() => {
  const l = state.live
  return [
    { k: '常住人口', v: l.population.toFixed(1), u: '万人', cls: '' },
    { k: '在途车辆', v: l.vehicles.toLocaleString('en-US'), u: '辆', cls: '' },
    {
      k: '路网拥堵指数',
      v: l.congestion.toFixed(2),
      u: '',
      cls: l.congestion > 2.2 ? 'bad' : l.congestion > 1.8 ? 'warn' : '',
    },
    { k: '空气质量', v: l.aqi, u: 'AQI', cls: l.aqi > 100 ? 'bad' : l.aqi > 75 ? 'warn' : '' },
    {
      k: '实时告警',
      v: l.alarms,
      u: '起',
      cls: l.alarms > 10 ? 'bad' : l.alarms > 5 ? 'warn' : '',
    },
    { k: '设备在线率', v: l.online.toFixed(1), u: '%', cls: l.online < 95 ? 'warn' : '' },
  ]
})
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <h1>聊城 · 东昌府区智慧城市三维可视化平台</h1>
      <span class="sub">LIAOCHENG DONGCHANGFU DISTRICT · CITY DIGITAL TWIN</span>
    </div>

    <div class="top-metrics">
      <div v-for="m in metrics" :key="m.k" class="tm" :class="m.cls">
        <div class="v">
          {{ m.v }}<small v-if="m.u">{{ m.u }}</small>
        </div>
        <div class="k">{{ m.k }}</div>
      </div>
    </div>

    <div class="top-right">
      <div class="clock">
        <div class="t">{{ time }}</div>
        <div class="d">{{ date }}</div>
      </div>
    </div>
  </header>
</template>
