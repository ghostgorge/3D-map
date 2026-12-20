<script setup>
/**
 * 移动端巡查 H5（阶段 7），入口 /m。独立页面：不加载三维场景，普通手机浏览器、企业微信 / 钉钉 / 政务 App 内置浏览器都能打开。
 *
 *   工单  处置员：本部门的待签收 / 处置中 / 待核查；值班员、管理员：全部未办结
 *         详情里签收、退回、拍照回传（提交办结），值班员还能派单、核查
 *   上报  现场发现问题：照片 + 定位 + 描述 → 待派单，指挥中心大屏实时出现
 *   我的  待发送队列（弱网重试）、我上报的事件、退出
 *
 * 数据与大屏是同一个数据源（mock / rest / ws），流转规则是同一份（workflow.js、roles.js），服务端裁决。
 * 后端连不上时显示上次同步到本机的工单（不显示演示数据）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import LoginView from '@/components/auth/LoginView.vue'
import TaskDetail from './TaskDetail.vue'
import ReportForm from './ReportForm.vue'
import { useOutbox } from './outbox.js'
import { ago, remain } from './format.js'
import { MOCK, useAuth } from '@/composables/useAuth.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { STATUS_META, isActive, isOverdue } from '@/data/workflow.js'
import { DEPT_MAP, SOURCE_NAMES } from '@/data/org.js'
import { ROLES, canReport } from '@/data/roles.js'
import { CITY_PKG } from '@/data/city.js'
import './mobile.css'

const { session, logout, expire } = useAuth()
const store = useDataStore()
const outbox = useOutbox()

const user = computed(() => session.user)
const inside = computed(() => session.state === 'ready')
const tab = ref('tasks')
const selectedId = ref(null)
const now = ref(Date.now())
let clock = null

/* ---------- 登录 / 数据 ---------- */
watch(
  inside,
  async (v) => {
    if (!v) {
      outbox.stop()
      store.reset()
      return
    }
    await store.bootstrap()
    store.start()
    outbox.init(session.user)
  },
  { immediate: true },
)
watch(
  () => store.status.state,
  (s) => s === 'unauthorized' && expire(),
)
onMounted(() => {
  document.querySelector('.boot-screen')?.remove()
  clock = setInterval(() => (now.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(clock))

/* ---------- 离线缓存：后端连不上时，显示上次同步的工单，而不是内置演示数据 ---------- */
const cacheKey = computed(() => `city_m_events:${user.value?.id}`)
const offline = computed(() => store.status.fallback)
const cached = ref([])
watch(offline, (v) => {
  if (!v) return
  try {
    cached.value = JSON.parse(localStorage.getItem(cacheKey.value) || '{"items":[]}').items
  } catch {
    cached.value = []
  }
})
const events = computed(() => (offline.value ? cached.value : store.data.events))

const relevant = computed(() => {
  const u = user.value
  if (!u) return []
  return events.value.filter((e) => isActive(e) && (u.role !== 'handler' || e.dept === u.dept || e.reporter?.id === u.id))
})
let saveTimer = null
watch(
  () => store.revs.events,
  () => {
    if (offline.value || !user.value) return
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(cacheKey.value, JSON.stringify({ at: Date.now(), items: relevant.value }))
      } catch {
        /* 存储满了：离线时就看不到缓存，不影响在线使用 */
      }
    }, 1000)
  },
)

/* ---------- 工单列表 ---------- */
const SEGMENTS = computed(() =>
  user.value?.role === 'handler'
    ? [
        { id: 'dispatched', label: '待签收' },
        { id: 'processing', label: '处置中' },
        { id: 'reviewing', label: '待核查' },
      ]
    : [
        { id: 'reported', label: '待派单' },
        { id: 'dispatched', label: '已派单' },
        { id: 'processing', label: '处置中' },
        { id: 'reviewing', label: '待核查' },
      ],
)
const seg = ref(null)
watch(
  SEGMENTS,
  (s) => {
    if (!s.some((x) => x.id === seg.value)) seg.value = s[0].id
  },
  { immediate: true },
)
const counts = computed(() => Object.fromEntries(SEGMENTS.value.map((s) => [s.id, relevant.value.filter((e) => e.status === s.id && (user.value.role !== 'handler' || e.dept === user.value.dept)).length])))
const list = computed(() =>
  relevant.value
    .filter((e) => e.status === seg.value && (user.value.role !== 'handler' || e.dept === user.value.dept))
    .sort((a, b) => isOverdue(b, now.value) - isOverdue(a, now.value) || (b.level === 'bad') - (a.level === 'bad') || b.time.localeCompare(a.time)),
)
const selected = computed(() => events.value.find((e) => e.id === selectedId.value) ?? null)
const myReports = computed(() =>
  events.value.filter((e) => e.reporter?.id === user.value?.id).sort((a, b) => b.time.localeCompare(a.time)).slice(0, 20),
)

function openEvent(id) {
  selectedId.value = id
  tab.value = 'tasks'
  window.scrollTo(0, 0)
}

const statusText = computed(() => {
  if (!outbox.state.online) return { txt: '无网络', cls: 'bad' }
  if (offline.value) return { txt: '后端未连接 · 显示本机缓存', cls: 'bad' }
  if (store.status.state === 'reconnecting') return { txt: '重连中', cls: 'warn' }
  return { txt: MOCK ? '演示模式' : '在线', cls: 'ok' }
})
</script>

<template>
  <LoginView v-if="!inside" />
  <div v-else class="m-app">
    <header class="m-top">
      <div class="m-brand">{{ CITY_PKG.brand?.short ?? CITY_PKG.name }} · 移动巡查</div>
      <span class="m-net" :class="statusText.cls">{{ statusText.txt }}</span>
    </header>

    <div v-if="outbox.pendingCount.value" class="m-banner" @click="tab = 'mine'">
      {{ outbox.pendingCount.value }} 项待发送{{ outbox.state.memoryOnly ? '（存储空间不足，请勿关闭页面）' : '' }} ›
    </div>
    <div v-for="d in outbox.state.done" :key="d.key" class="m-banner ok">✓ 已发送：{{ d.title }}</div>

    <main class="m-main">
      <!-- 工单 -->
      <template v-if="tab === 'tasks'">
        <TaskDetail v-if="selected" :event="selected" :user="user" :now="now" @back="selectedId = null" />
        <template v-else>
          <nav class="m-seg">
            <button v-for="s in SEGMENTS" :key="s.id" :class="{ on: seg === s.id }" @click="seg = s.id">
              {{ s.label }}<i v-if="counts[s.id]">{{ counts[s.id] }}</i>
            </button>
          </nav>
          <p v-if="user.role === 'handler'" class="m-hint">{{ DEPT_MAP[user.dept]?.name ?? '未分配部门' }}的工单</p>
          <ul class="m-list">
            <li v-for="e in list" :key="e.id" class="m-item" :class="{ overdue: isOverdue(e, now) }" @click="openEvent(e.id)">
              <div class="m-row">
                <span class="m-level" :class="e.level">{{ e.level === 'bad' ? '紧急' : '一般' }}</span>
                <span class="m-dim">{{ SOURCE_NAMES[e.source] ?? e.source }} · {{ ago(e.time, now) }}</span>
              </div>
              <div class="m-item-text">{{ e.text }}</div>
              <div class="m-row m-dim">
                <span>{{ DEPT_MAP[e.dept]?.name ?? '未派单' }}</span>
                <span v-if="remain(e, now)" :class="{ bad: remain(e, now).bad }">{{ remain(e, now).txt }}</span>
              </div>
              <span v-if="outbox.pendingFor(e.id)" class="m-pending">待发送</span>
            </li>
            <li v-if="!list.length" class="m-empty">暂无「{{ SEGMENTS.find((s) => s.id === seg)?.label }}」的工单</li>
          </ul>
        </template>
      </template>

      <!-- 上报 -->
      <template v-else-if="tab === 'report'">
        <ReportForm v-if="canReport(user)" :user="user" @done="tab = 'mine'" />
        <p v-else class="m-empty">「{{ ROLES[user.role]?.label }}」账号只读，不能上报事件</p>
      </template>

      <!-- 我的 -->
      <template v-else>
        <div class="m-card">
          <div class="m-row">
            <b>{{ user.name }}</b>
            <span class="m-dim">{{ ROLES[user.role]?.label }}{{ user.dept ? ` · ${DEPT_MAP[user.dept]?.name}` : '' }}</span>
          </div>
        </div>

        <div class="m-card">
          <h3>待发送 <small class="m-dim">（有网后自动发送）</small></h3>
          <ul class="m-outbox">
            <li v-for="i in outbox.state.items" :key="i.key" :class="i.state">
              <div class="m-row">
                <b>{{ i.title }}</b>
                <span class="m-dim">{{ i.photos.length ? `📷 ${i.photoIds.filter(Boolean).length}/${i.photos.length}` : '' }}</span>
              </div>
              <div class="m-dim">{{ i.state === 'sending' ? '发送中…' : i.error || '等待发送' }}</div>
              <div v-if="i.state === 'failed'" class="m-actions">
                <button class="m-btn sm" @click="outbox.retry(i.key)">重试</button>
                <button class="m-btn sm danger" @click="outbox.remove(i.key)">放弃</button>
              </div>
            </li>
            <li v-if="!outbox.state.items.length" class="m-dim">没有待发送的内容</li>
          </ul>
          <button v-if="outbox.state.items.length" class="m-btn sm" @click="outbox.flush(true)">立即重试</button>
        </div>

        <div class="m-card">
          <h3>我上报的</h3>
          <ul class="m-list compact">
            <li v-for="e in myReports" :key="e.id" class="m-item" @click="openEvent(e.id)">
              <div class="m-row">
                <span class="m-item-text">{{ e.text }}</span>
                <span class="m-chip" :style="{ color: STATUS_META[e.status].color, borderColor: STATUS_META[e.status].color }">{{ STATUS_META[e.status].label }}</span>
              </div>
            </li>
            <li v-if="!myReports.length" class="m-dim">还没有上报过</li>
          </ul>
        </div>

        <div class="m-actions">
          <a class="m-btn" href="/">打开指挥大屏</a>
          <button class="m-btn danger" @click="logout">退出登录</button>
        </div>
      </template>
    </main>

    <nav class="m-tabbar">
      <button :class="{ on: tab === 'tasks' }" @click="(tab = 'tasks'), (selectedId = null)">
        <span>☰</span>工单<i v-if="relevant.length">{{ relevant.length }}</i>
      </button>
      <button :class="{ on: tab === 'report' }" @click="tab = 'report'"><span>＋</span>上报</button>
      <button :class="{ on: tab === 'mine' }" @click="tab = 'mine'">
        <span>◎</span>我的<i v-if="outbox.pendingCount.value">{{ outbox.pendingCount.value }}</i>
      </button>
    </nav>
  </div>
</template>
