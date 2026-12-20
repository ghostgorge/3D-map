<script setup>
/**
 * 配置后台 /admin（阶段 4）。独立页面，不加载三维场景（值班室的普通电脑也能流畅打开）。
 *
 *   地标点位 / 片区信息 / 图层 / 顶部指标卡 —— 存入数据库，已打开的大屏实时生效（见 useSiteConfig）
 *   用户管理 / 审计日志 —— 阶段 3 的功能，搬到这里
 *
 * 只有管理员能进；其他角色登录后看到无权限提示。
 */
import { computed, onMounted, ref, watch } from 'vue'

import ConfigTab from './ConfigTab.vue'
import UsersPane from './UsersPane.vue'
import AuditPane from './AuditPane.vue'
import LoginView from '@/components/auth/LoginView.vue'
import PasswordDialog from '@/components/auth/PasswordDialog.vue'
import { MOCK, useAuth } from '@/composables/useAuth.js'
import { configApi } from '@/data-source/configApi.js'
import { KIND_META } from '@/data/siteConfig.js'
import { CITY_PKG } from '@/data/city.js'
import './admin.css'

const { session, role, isAdmin, logout } = useAuth()

const TABS = [
  { id: 'landmark', label: '地标点位', group: '大屏配置' },
  { id: 'district', label: '片区信息', group: '大屏配置' },
  { id: 'layer', label: '图层', group: '大屏配置' },
  { id: 'card', label: '顶部指标卡', group: '大屏配置' },
  { id: 'users', label: '用户管理', group: '系统' },
  { id: 'audit', label: '审计日志', group: '系统' },
]
const fromHash = () => TABS.find((t) => t.id === location.hash.slice(1))?.id ?? 'landmark'
const tab = ref(fromHash())
watch(tab, (t) => history.replaceState(null, '', `#${t}`))
window.addEventListener('hashchange', () => (tab.value = fromHash()))

const inside = computed(() => session.state === 'ready')
const defaults = ref(null)
const overrides = ref([])
const loadError = ref('')

async function reload() {
  overrides.value = await configApi.list()
}
async function load() {
  loadError.value = ''
  try {
    const [d] = await Promise.all([configApi.defaults(), reload()])
    defaults.value = d
  } catch (e) {
    loadError.value = e.message
  }
}

watch(
  () => inside.value && isAdmin.value,
  (ok) => ok && !defaults.value && load(),
  { immediate: true },
)

const counts = computed(() => {
  const c = {}
  for (const o of overrides.value) c[o.kind] = (c[o.kind] ?? 0) + 1
  return c
})

onMounted(() => {
  document.title = `配置后台 · ${CITY_PKG.brand.title}`
  document.querySelector('.boot-screen')?.remove()
})
</script>

<template>
  <LoginView v-if="!inside" />

  <div v-else class="admin">
    <header class="admin-top">
      <h1>配置后台 <small>{{ CITY_PKG.brand.title }}</small></h1>
      <span class="grow" />
      <span v-if="MOCK" class="admin-mock">演示模式：配置存在本浏览器里，同一浏览器打开的大屏实时生效</span>
      <a class="adm-btn ghost" href="/" target="_blank" rel="noopener">打开大屏 ↗</a>
      <span class="admin-user">{{ session.user.name }} · {{ role?.label }}</span>
      <button v-if="!MOCK" class="adm-btn ghost" @click="session.dialog = 'password'">修改口令</button>
      <button class="adm-btn ghost" @click="logout()">退出</button>
    </header>

    <div v-if="!isAdmin" class="admin-deny">
      <p>配置后台只对管理员开放。当前账号是「{{ role?.label }}」。</p>
      <a class="adm-btn" href="/">返回大屏</a>
    </div>

    <div v-else class="admin-body">
      <nav class="admin-nav">
        <template v-for="(t, i) in TABS" :key="t.id">
          <div v-if="i === 0 || TABS[i - 1].group !== t.group" class="admin-nav-group">{{ t.group }}</div>
          <button :class="{ on: tab === t.id }" :data-tab="t.id" @click="tab = t.id">
            {{ t.label }}
            <em v-if="counts[t.id]" :title="`${counts[t.id]} 项与默认值不同`">{{ counts[t.id] }}</em>
          </button>
        </template>
        <p class="admin-nav-note">
          大屏配置只保存与出厂值不同的部分；任何一项都可以「恢复默认」。修改实时推送到已打开的大屏，并记入审计日志。
        </p>
      </nav>

      <main class="admin-main">
        <template v-if="KIND_META[tab]">
          <div v-if="loadError" class="adm-error">
            读取配置失败：{{ loadError }}
            <button class="adm-btn ghost" @click="load()">重试</button>
          </div>
          <div v-else-if="!defaults" class="adm-note">加载中…</div>
          <ConfigTab v-else :key="tab" :kind="tab" :defaults="defaults" :overrides="overrides" :reload="reload" />
        </template>
        <UsersPane v-else-if="tab === 'users'" />
        <AuditPane v-else-if="tab === 'audit'" />
      </main>
    </div>
  </div>

  <PasswordDialog v-if="session.dialog === 'password'" />
</template>

<style scoped>
.admin {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  font-family: var(--hud-font);
  color: var(--txt);
  background: var(--bg-0);
}
.admin-top {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-1);
}
.admin-top h1 {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: var(--txt-key);
}
.admin-top h1 small {
  margin-left: 10px;
  font-size: 12px;
  font-weight: normal;
  letter-spacing: 0.04em;
  color: var(--txt-dim);
}
.admin-top a {
  text-decoration: none;
}
.admin-user {
  font-size: 13px;
  color: var(--cy);
}
.admin-mock {
  font-size: 12px;
  color: var(--gold);
}
.grow {
  flex: 1;
}
.admin-body {
  flex: 1;
  display: grid;
  grid-template-columns: 170px 1fr;
  min-height: 0;
}
.admin-nav {
  padding: 12px 10px;
  border-right: 1px solid var(--line-soft);
  overflow: auto;
}
.admin-nav-group {
  margin: 12px 6px 6px;
  font-size: 11px;
  letter-spacing: 0.12em;
  color: var(--txt-dim);
}
.admin-nav-group:first-child {
  margin-top: 0;
}
.admin-nav button {
  display: flex;
  justify-content: space-between;
  width: 100%;
  margin-bottom: 2px;
  padding: 8px 10px;
  font: inherit;
  font-size: 14px;
  text-align: left;
  color: var(--txt);
  background: transparent;
  border: 0;
  border-left: 2px solid transparent;
  cursor: pointer;
}
.admin-nav button:hover {
  background: rgba(0, 229, 255, 0.05);
}
.admin-nav button.on {
  color: var(--cy);
  background: rgba(0, 229, 255, 0.08);
  border-left-color: var(--cy);
}
.admin-nav em {
  font-style: normal;
  font-size: 11px;
  padding: 0 6px;
  color: var(--gold);
  border: 1px solid rgba(255, 211, 92, 0.5);
}
.admin-nav-note {
  margin: 18px 6px 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--txt-dim);
}
.admin-main {
  padding: 14px 18px;
  min-height: 0;
  overflow: auto;
}
.admin-deny {
  margin: 80px auto;
  text-align: center;
  font-size: 15px;
}
.admin-deny p {
  margin-bottom: 18px;
}
</style>
