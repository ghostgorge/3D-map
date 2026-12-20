<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { useIncidents } from '@/composables/useIncidents.js'
import { MOCK, useAuth } from '@/composables/useAuth.js'
import { DEPT_MAP } from '@/data/org.js'

const { state } = useCityStore()
const { status } = useDataStore()
const { openPanel } = useIncidents()
const { session, role, isAdmin, logout } = useAuth()

/* 当前用户菜单 */
const menuOpen = ref(false)
const who = computed(() => {
  const u = session.user
  if (!u) return null
  return { name: u.name, sub: [role.value?.label, u.dept && DEPT_MAP[u.dept]?.name].filter(Boolean).join(' · ') }
})
function openDialog(d) {
  menuOpen.value = false
  session.dialog = d
}
function signOut() {
  menuOpen.value = false
  logout()
}
const closeMenu = (e) => {
  if (!e.target.closest?.('.user-menu')) menuOpen.value = false
}
onMounted(() => window.addEventListener('pointerdown', closeMenu))
onUnmounted(() => window.removeEventListener('pointerdown', closeMenu))

/* 数据源状态：让现场一眼看出当前是模拟数据、实时数据，还是后端掉线后的兜底数据 */
const STATE_TEXT = { idle: '未启动', loading: '加载中', live: '实时', reconnecting: '重连中', offline: '离线' }
const dataBadge = computed(() => {
  const src = status.source.toUpperCase()
  if (status.source === 'mock') return { text: 'MOCK · 模拟数据', cls: 'mock', title: '浏览器内模拟数据，未接入后端' }
  if (status.fallback) return { text: `${src} · 离线 · 兜底数据`, cls: 'bad', title: status.error ?? '' }
  const cls = status.state === 'live' ? 'ok' : 'warn'
  return { text: `${src} · ${STATE_TEXT[status.state] ?? status.state}`, cls, title: status.error ?? '' }
})

const now = ref(new Date())
let t = null
onMounted(() => (t = setInterval(() => (now.value = new Date()), 1000)))
onUnmounted(() => clearInterval(t))

const time = computed(() =>
  now.value.toLocaleTimeString('zh-CN', { hour12: false }),
)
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
    { k: '路网拥堵指数', v: l.congestion.toFixed(2), u: '', cls: l.congestion > 2.2 ? 'bad' : l.congestion > 1.8 ? 'warn' : '' },
    { k: '空气质量', v: l.aqi, u: 'AQI', cls: l.aqi > 100 ? 'bad' : l.aqi > 75 ? 'warn' : '' },
    {
      k: l.overdue ? `实时告警 · 超时 ${l.overdue}` : '实时告警',
      v: l.alarms,
      u: '起',
      cls: l.overdue || l.alarms > 10 ? 'bad' : l.alarms > 5 ? 'warn' : '',
      onClick: () => openPanel('active'),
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
      <div
        v-for="m in metrics"
        :key="m.u || m.k"
        class="tm"
        :class="[m.cls, { clickable: m.onClick }]"
        :title="m.onClick ? '打开事件处置中心' : undefined"
        @click="m.onClick?.()"
      >
        <div class="v">{{ m.v }}<small v-if="m.u">{{ m.u }}</small></div>
        <div class="k">{{ m.k }}</div>
      </div>
    </div>

    <div class="top-right">
      <div class="data-badge" :class="dataBadge.cls" :title="dataBadge.title">
        <i />{{ dataBadge.text }}
      </div>
      <div v-if="who" class="user-menu" :class="{ open: menuOpen }">
        <button class="user-chip" :title="role?.desc" @click="menuOpen = !menuOpen">
          <b>{{ who.name }}</b><span>{{ who.sub }}</span>
        </button>
        <div v-if="menuOpen" class="user-drop">
          <div class="user-drop-desc">{{ role?.desc }}</div>
          <button v-if="!MOCK" @click="openDialog('password')">修改口令</button>
          <button v-if="isAdmin" @click="openDialog('admin')">系统管理（用户 / 审计）</button>
          <button class="danger" @click="signOut()">退出登录</button>
        </div>
      </div>
      <button v-else-if="session.state === 'guest'" class="user-chip" @click="signOut()">
        <b>访客</b><span>登录</span>
      </button>
      <div class="clock">
        <div class="t">{{ time }}</div>
        <div class="d">{{ date }}</div>
      </div>
    </div>
  </header>
</template>
