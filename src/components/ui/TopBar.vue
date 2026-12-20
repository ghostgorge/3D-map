<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { useIncidents } from '@/composables/useIncidents.js'
import { MOCK, useAuth } from '@/composables/useAuth.js'
import { DEPT_MAP } from '@/data/org.js'
import { useSiteConfig } from '@/composables/useSiteConfig.js'
import { cardTone, formatCard } from '@/data/siteConfig.js'
import { CITY_PKG } from '@/data/city.js'

const BRAND = CITY_PKG.brand

const { state } = useCityStore()
const { status } = useDataStore()
const { openPanel } = useIncidents()
const { session, role, isAdmin, logout } = useAuth()
const site = useSiteConfig()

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

/*
 * 顶部指标卡：哪些卡、名称、单位、阈值来自配置后台（阶段 4，src/data/siteConfig.js），
 * 取值来自 data.metrics[card.key]。外部系统推一个新指标、后台加一张卡，就能上屏。
 */
const metrics = computed(() => {
  const l = state.live
  return site.view.cards
    .filter((c) => !c.hidden)
    .map((c) => {
      const v = l[c.key]
      if (c.id === 'alarms') {
        // 告警卡：显示超时数，有超时就标红，点击打开处置中心
        return {
          id: c.id,
          k: l.overdue ? `${c.label} · 超时 ${l.overdue}` : c.label,
          v: formatCard(c, v),
          u: c.unit,
          cls: l.overdue ? 'bad' : cardTone(c, v),
          onClick: () => openPanel('active'),
        }
      }
      return { id: c.id, k: c.label, v: formatCard(c, v), u: c.unit, cls: cardTone(c, v) }
    })
})
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <h1>{{ BRAND.title }}</h1>
      <span class="sub">{{ BRAND.en }}</span>
    </div>

    <div class="top-metrics">
      <div
        v-for="m in metrics"
        :key="m.id"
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
          <a v-if="isAdmin" href="/admin" target="_blank" rel="noopener" @click="menuOpen = false">配置后台（点位 / 用户 / 审计）↗</a>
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
