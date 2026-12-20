<script setup>
/**
 * 用户管理（仅管理员）。规则（部门必填、不能停用自己、至少保留一个管理员）都由服务端校验，这里只显示错误信息。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'

import { MOCK, useAuth } from '@/composables/useAuth.js'
import { authApi } from '@/data-source/authApi.js'
import { DEPARTMENTS, DEPT_MAP } from '@/data/org.js'
import { ROLES, ROLE_IDS, needsDept } from '@/data/roles.js'
import { ACTIONS, STATUS_META } from '@/data/workflow.js'
import { fmtTime as fmt, roleLabel, deptName } from './format.js'
import './admin.css'

const { session } = useAuth()

/* ======================= 用户 ======================= */
const users = ref([])
const uBusy = ref(false)
const uError = ref('')
// 一次性展示的口令（新建 / 重置），关掉就不再出现
const secret = ref(null)

async function loadUsers() {
  uError.value = ''
  try {
    users.value = (await authApi.listUsers()).items
  } catch (e) {
    uError.value = e.message
  }
}

const blank = () => ({ username: '', name: '', role: 'handler', dept: '', password: '' })
const nu = reactive(blank())
const showCreate = ref(false)

async function create() {
  uBusy.value = true
  uError.value = ''
  try {
    const body = { username: nu.username.trim(), name: nu.name.trim(), role: nu.role }
    if (needsDept(nu.role) || nu.dept) body.dept = nu.dept || null
    if (nu.password) body.password = nu.password
    const r = await authApi.createUser(body)
    if (r.initialPassword) secret.value = { who: `${r.user.name}（${r.user.username}）`, pw: r.initialPassword, kind: '初始口令' }
    Object.assign(nu, blank())
    showCreate.value = false
    await loadUsers()
  } catch (e) {
    uError.value = e.message
  } finally {
    uBusy.value = false
  }
}

// 行内编辑
const edit = reactive({ id: null, name: '', role: '', dept: '' })
function startEdit(u) {
  Object.assign(edit, { id: u.id, name: u.name, role: u.role, dept: u.dept ?? '' })
}
async function saveEdit(u) {
  const patch = {}
  if (edit.name !== u.name) patch.name = edit.name.trim()
  if (edit.role !== u.role) patch.role = edit.role
  const dept = needsDept(edit.role) ? edit.dept || null : null
  if (dept !== (u.dept ?? null)) patch.dept = dept
  if (!Object.keys(patch).length) return (edit.id = null)
  await patchUser(u, patch, patch.role || 'dept' in patch ? `修改 ${u.name} 的角色 / 部门后，对方需要重新登录。确定？` : null)
  if (!uError.value) edit.id = null
}

async function patchUser(u, patch, ask) {
  if (ask && !window.confirm(ask)) return
  uBusy.value = true
  uError.value = ''
  try {
    await authApi.updateUser(u.id, patch)
    await loadUsers()
  } catch (e) {
    uError.value = e.message
  } finally {
    uBusy.value = false
  }
}

const toggle = (u) =>
  patchUser(u, { disabled: !u.disabled }, u.disabled ? null : `停用 ${u.name}（${u.username}）？对方会被立即踢下线。`)

async function reset(u) {
  if (!window.confirm(`重置 ${u.name}（${u.username}）的口令？旧口令立即失效，对方下次登录须修改。`)) return
  uBusy.value = true
  uError.value = ''
  try {
    const { password } = await authApi.resetPassword(u.id)
    secret.value = { who: `${u.name}（${u.username}）`, pw: password, kind: '临时口令' }
    await loadUsers()
  } catch (e) {
    uError.value = e.message
  } finally {
    uBusy.value = false
  }
}

const userState = (u) => (u.disabled ? { t: '停用', c: 'off' } : u.mustChangePassword ? { t: '待改口令', c: 'warn' } : { t: '正常', c: 'ok' })


onMounted(() => !MOCK && loadUsers())
</script>

<template>
  <div v-if="MOCK" class="adm-note">演示模式（未接入后端）没有用户管理。请以 <code>VITE_DATA_SOURCE=ws</code> 连接后端后使用，见 docs/API.md。</div>
  <div class="adm-pane">
        <div v-if="secret" class="adm-secret">
          <div>
            {{ secret.who }} 的{{ secret.kind }}：<code>{{ secret.pw }}</code>
            <small>只显示这一次，请当面或电话告知本人；对方首次登录时须修改。</small>
          </div>
          <button class="adm-btn ghost" @click="secret = null">我已记下</button>
        </div>
        <div v-if="uError" class="adm-error">{{ uError }}</div>

        <div class="adm-bar">
          <button class="adm-btn" @click="showCreate = !showCreate">{{ showCreate ? '收起' : '＋ 新建用户' }}</button>
          <span class="grow" />
          <span class="adm-hint">角色：{{ ROLE_IDS.map((r) => `${ROLES[r].label}（${ROLES[r].desc}）`).join('；') }}</span>
        </div>

        <form v-if="showCreate" class="adm-create" @submit.prevent="create()">
          <input v-model="nu.username" name="new-username" placeholder="用户名（3-32 位字母数字）" required />
          <input v-model="nu.name" name="new-name" placeholder="姓名" required />
          <select v-model="nu.role" name="new-role">
            <option v-for="r in ROLE_IDS" :key="r" :value="r">{{ ROLES[r].label }}</option>
          </select>
          <select v-model="nu.dept" name="new-dept" :disabled="!needsDept(nu.role)">
            <option value="">{{ needsDept(nu.role) ? '选择部门' : '（无需部门）' }}</option>
            <option v-for="d in DEPARTMENTS" :key="d.id" :value="d.id">{{ d.name }}</option>
          </select>
          <input v-model="nu.password" name="new-password" type="password" autocomplete="new-password" placeholder="初始口令（留空自动生成）" />
          <button class="adm-btn" type="submit" :disabled="uBusy">创建</button>
        </form>

        <table class="adm-table">
          <thead>
            <tr>
              <th>用户名</th>
              <th>姓名</th>
              <th>角色</th>
              <th>部门</th>
              <th>状态</th>
              <th>最后登录</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in users" :key="u.id" :class="{ off: u.disabled }">
              <td>
                {{ u.username }}<span v-if="u.id === session.user?.id" class="adm-me">我</span>
              </td>
              <template v-if="edit.id === u.id">
                <td><input v-model="edit.name" class="adm-in" /></td>
                <td>
                  <select v-model="edit.role" class="adm-in" :disabled="u.id === session.user?.id">
                    <option v-for="r in ROLE_IDS" :key="r" :value="r">{{ ROLES[r].label }}</option>
                  </select>
                </td>
                <td>
                  <select v-model="edit.dept" class="adm-in" :disabled="!needsDept(edit.role)">
                    <option value="">—</option>
                    <option v-for="d in DEPARTMENTS" :key="d.id" :value="d.id">{{ d.name }}</option>
                  </select>
                </td>
              </template>
              <template v-else>
                <td>{{ u.name }}</td>
                <td>{{ roleLabel(u.role) }}</td>
                <td>{{ deptName(u.dept) }}</td>
              </template>
              <td><span class="adm-state" :class="userState(u).c">{{ userState(u).t }}</span></td>
              <td>{{ fmt(u.lastLoginAt) }}</td>
              <td class="adm-ops">
                <template v-if="edit.id === u.id">
                  <button :disabled="uBusy" @click="saveEdit(u)">保存</button>
                  <button @click="edit.id = null">取消</button>
                </template>
                <template v-else>
                  <button :disabled="uBusy" @click="startEdit(u)">编辑</button>
                  <button :disabled="uBusy" @click="reset(u)">重置口令</button>
                  <button v-if="u.id !== session.user?.id" :disabled="uBusy" :class="{ danger: !u.disabled }" @click="toggle(u)">
                    {{ u.disabled ? '启用' : '停用' }}
                  </button>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
</template>
