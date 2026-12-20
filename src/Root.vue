<script setup>
/**
 * 根组件：登录闸门。
 *
 *   未登录        只显示登录页，不加载三维场景（省掉一次无用的 WebGL 初始化）
 *   登录后        拉首屏数据 → 挂载大屏 App
 *   退出 / 失效   停数据源、清空数据，登录页盖在场景上面；场景保留不卸载，
 *                 重新登录后直接续上，不重建 WebGL 上下文（本项目对黑屏很敏感）
 */
import { computed, ref, watch } from 'vue'

import App from './App.vue'
import LoginView from '@/components/auth/LoginView.vue'
import PasswordDialog from '@/components/auth/PasswordDialog.vue'
import AdminPanel from '@/components/auth/AdminPanel.vue'
import { useAuth } from '@/composables/useAuth.js'
import { useDataStore } from '@/composables/useDataStore.js'

const { session, expire } = useAuth()
const store = useDataStore()

const inside = computed(() => session.state === 'ready' || session.state === 'guest')
// main.js 在已登录时已经 bootstrap 过，这里直接挂载
const appMounted = ref(inside.value)

watch(inside, async (now) => {
  if (!now) {
    store.reset()
    return
  }
  await store.bootstrap()
  if (appMounted.value) store.start() // 场景还在：App 的 onMounted 不会再跑，这里补上
  else appMounted.value = true
})

// 数据源发现凭证失效（WebSocket 4001、接口 401）
watch(
  () => store.status.state,
  (s) => {
    if (s === 'unauthorized') expire()
  },
  { immediate: true },
)
</script>

<template>
  <App v-if="appMounted" />
  <LoginView v-if="!inside" :overlay="appMounted" />
  <PasswordDialog v-if="session.dialog === 'password'" />
  <AdminPanel v-if="session.dialog === 'admin'" />
</template>
