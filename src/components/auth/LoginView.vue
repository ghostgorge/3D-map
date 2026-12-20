<script setup>
/**
 * 登录页。
 *   后端模式：用户名 + 口令；演示模式（DEMO_USERS=1）下列出演示账号，点一下即登录
 *   mock 模式：没有后端，点选一个角色进入
 *   首次登录 / 被重置口令：切到强制改口令表单
 *   PUBLIC_READ=1：可以不登录只读浏览
 */
import { computed, onMounted, reactive, ref } from 'vue'

import PasswordForm from './PasswordForm.vue'
import { MOCK, useAuth } from '@/composables/useAuth.js'
import { DEPT_MAP } from '@/data/org.js'
import { ROLES } from '@/data/roles.js'
import { CITY_PKG } from '@/data/city.js'

defineProps({
  // 场景已加载过（退出 / 过期后重新登录）：盖在场景上面
  overlay: { type: Boolean, default: false },
})

const { session, init, login, logout, browseAsGuest } = useAuth()

const form = reactive({ username: '', password: '' })
const busy = ref(false)
const error = ref('')

onMounted(() => document.querySelector('.boot-screen')?.remove())

const demo = computed(() => session.config?.demoUsers ?? [])
const backendDown = computed(() => !MOCK && !session.config)

async function submit(username = form.username, password = form.password) {
  if (busy.value) return
  if (!MOCK && (!username || !password)) {
    error.value = '请输入用户名和口令'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await login(username.trim(), password)
    form.password = ''
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

function pick(a) {
  form.username = a.username
  form.password = a.password ?? ''
  submit(a.username, a.password ?? '')
}

async function retry() {
  busy.value = true
  await init()
  busy.value = false
}

const subtitle = (a) => [ROLES[a.role]?.label, a.dept && DEPT_MAP[a.dept]?.name].filter(Boolean).join(' · ')
</script>

<template>
  <div class="login" :class="{ overlay }">
    <div class="login-card">
      <div class="login-brand">
        <h1>{{ CITY_PKG.brand.short }}</h1>
        <p>智慧城市三维可视化平台</p>
        <span>SMART CITY DIGITAL TWIN PLATFORM</span>
      </div>

      <!-- 首次登录 / 口令被重置：必须先改口令 -->
      <template v-if="session.state === 'pending'">
        <div class="login-tip">
          {{ session.user.name }}，这是首次登录或口令已被管理员重置，请先设置新口令。
        </div>
        <PasswordForm forced />
        <button class="login-link" @click="logout()">换个账号登录</button>
      </template>

      <template v-else-if="backendDown">
        <div class="login-error">{{ session.error }}</div>
        <button class="login-btn" :disabled="busy" @click="retry()">{{ busy ? '连接中…' : '重新连接' }}</button>
      </template>

      <template v-else>
        <div v-if="session.notice" class="login-tip warn">{{ session.notice }}</div>

        <form v-if="!MOCK" class="login-form" @submit.prevent="submit()">
          <label>
            <span>用户名</span>
            <input v-model="form.username" name="username" autocomplete="username" autofocus />
          </label>
          <label>
            <span>口令</span>
            <input v-model="form.password" name="password" type="password" autocomplete="current-password" />
          </label>
          <div v-if="error" class="login-error">{{ error }}</div>
          <button class="login-btn" type="submit" :disabled="busy">{{ busy ? '登录中…' : '登 录' }}</button>
        </form>
        <div v-else-if="error" class="login-error">{{ error }}</div>

        <div v-if="demo.length" class="login-demo">
          <div class="login-sub">
            {{ MOCK ? '演示模式（未接入后端）：选择一个角色进入' : '演示账号（点击直接登录）' }}
          </div>
          <button v-for="a in demo" :key="a.username" class="login-acc" :disabled="busy" @click="pick(a)">
            <b>{{ a.name }}</b>
            <span>{{ subtitle(a) }}</span>
            <em>{{ ROLES[a.role]?.desc }}</em>
          </button>
        </div>

        <button v-if="session.config?.publicRead" class="login-link" @click="browseAsGuest()">不登录，只读浏览大屏 ›</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.login {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: grid;
  place-items: center;
  overflow: auto;
  padding: 24px;
  font-family: var(--hud-font);
  color: var(--txt);
  background:
    radial-gradient(ellipse at 50% 40%, rgba(0, 229, 255, 0.1), transparent 60%),
    linear-gradient(rgba(0, 229, 255, 0.05) 1px, transparent 1px) 0 0 / 40px 40px,
    linear-gradient(90deg, rgba(0, 229, 255, 0.05) 1px, transparent 1px) 0 0 / 40px 40px,
    var(--bg-0);
}
/* 退出 / 过期后盖在场景上：不透明，不让未登录的人看到画面 */
.login.overlay {
  background-color: rgba(3, 8, 15, 0.97);
  backdrop-filter: blur(12px);
}
.login-card {
  width: min(440px, 100%);
  padding: 30px 32px 26px;
  background: var(--panel-solid);
  border: 1px solid var(--line);
  box-shadow: 0 0 40px rgba(0, 229, 255, 0.08), inset 0 0 24px rgba(0, 229, 255, 0.05);
}
.login-brand {
  text-align: center;
  margin-bottom: 22px;
}
.login-brand h1 {
  font-size: 26px;
  letter-spacing: 0.3em;
  font-weight: 600;
  background: linear-gradient(180deg, #fff, var(--blue));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.login-brand p {
  margin-top: 6px;
  font-size: 14px;
  letter-spacing: 0.2em;
}
.login-brand span {
  display: block;
  margin-top: 6px;
  font-size: 10px;
  letter-spacing: 0.32em;
  color: #4d8bb0;
}
.login-form label {
  display: block;
  margin-bottom: 12px;
}
.login-form label span,
.login-sub {
  display: block;
  font-size: 12px;
  color: var(--txt-dim);
  margin-bottom: 6px;
}
.login-form input,
:deep(.pw-form input) {
  width: 100%;
  padding: 9px 11px;
  font: inherit;
  font-size: 14px;
  color: var(--txt-key);
  background: rgba(0, 20, 36, 0.8);
  border: 1px solid var(--line);
  outline: none;
}
.login-form input:focus {
  border-color: var(--cy);
}
.login-btn {
  width: 100%;
  margin-top: 6px;
  padding: 10px;
  font: inherit;
  font-size: 15px;
  letter-spacing: 0.2em;
  color: #001018;
  background: linear-gradient(180deg, #4ff0ff, #00b8d4);
  border: 0;
  cursor: pointer;
}
.login-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.login-error {
  margin: 8px 0;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--red);
  background: rgba(255, 92, 122, 0.08);
  border-left: 2px solid var(--red);
}
.login-tip {
  margin-bottom: 14px;
  padding: 8px 10px;
  font-size: 13px;
  line-height: 1.6;
  background: rgba(0, 229, 255, 0.06);
  border-left: 2px solid var(--cy);
}
.login-tip.warn {
  color: var(--gold);
  background: rgba(255, 211, 92, 0.08);
  border-color: var(--gold);
}
.login-demo {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px dashed var(--line-soft);
}
.login-acc {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 10px;
  width: 100%;
  margin-bottom: 8px;
  padding: 8px 12px;
  font: inherit;
  text-align: left;
  color: var(--txt);
  background: rgba(0, 229, 255, 0.04);
  border: 1px solid var(--line-soft);
  cursor: pointer;
}
.login-acc:hover:not(:disabled) {
  border-color: var(--cy);
  background: rgba(0, 229, 255, 0.1);
}
.login-acc b {
  font-size: 14px;
  color: var(--txt-key);
}
.login-acc span {
  font-size: 12px;
  color: var(--cy);
  align-self: center;
}
.login-acc em {
  grid-column: 1 / -1;
  font-style: normal;
  font-size: 11px;
  color: var(--txt-dim);
}
.login-link {
  display: block;
  margin: 14px auto 0;
  font: inherit;
  font-size: 12px;
  color: var(--txt-dim);
  background: none;
  border: 0;
  cursor: pointer;
}
.login-link:hover {
  color: var(--cy);
}
</style>
