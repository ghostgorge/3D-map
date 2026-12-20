<script setup>
/**
 * 系统管理（仅管理员）：用户管理 + 审计日志。
 * 所有规则（部门必填、不能停用自己、至少保留一个管理员）都由服务端校验，这里只把错误信息显示出来。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'

import Modal from './Modal.vue'
import { MOCK, useAuth } from '@/composables/useAuth.js'
import { authApi } from '@/data-source/authApi.js'
import { DEPARTMENTS, DEPT_MAP } from '@/data/org.js'
import { ROLES, ROLE_IDS, needsDept } from '@/data/roles.js'
import { ACTIONS, STATUS_META } from '@/data/workflow.js'

const { session } = useAuth()
const tab = ref('users')
const close = () => (session.dialog = null)

const fmt = (iso) =>
  iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'
const roleLabel = (r) => ROLES[r]?.label ?? (r === 'system' ? '外部系统' : (r ?? '—'))
const deptName = (d) => (d ? (DEPT_MAP[d]?.name ?? d) : '—')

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

/* ======================= 审计 ======================= */
const AUDIT_FILTERS = [
  { id: '', label: '全部' },
  { id: 'auth', label: '登录' },
  { id: 'incident', label: '工单' },
  { id: 'user', label: '用户管理' },
  { id: 'ingest', label: '外部写入' },
]
const ACTION_TEXT = {
  'auth.login': '登录',
  'auth.logout': '退出',
  'auth.password': '修改口令',
  'user.create': '新建用户',
  'user.update': '修改用户',
  'user.reset_password': '重置口令',
  'ingest.put': '外部写入',
  'ingest.patch': '外部更新',
  'ingest.delete': '外部删除',
  ...Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [`incident.${k}`, `工单 · ${a.label}`])),
}
const REASON = { bad_password: '口令错误', unknown_user: '账号不存在', disabled: '账号已停用', locked: '多次失败已锁定', bad_old_password: '原口令错误' }
const FIELD = { name: '姓名', role: '角色', dept: '部门', disabled: '停用' }

const aq = reactive({ action: '', failedOnly: false })
const audit = ref([])
const aBusy = ref(false)
const aError = ref('')
const aMore = ref(false)
const PAGE = 100

async function loadAudit(more = false) {
  aBusy.value = true
  aError.value = ''
  try {
    const q = { limit: PAGE, action: aq.action, ok: aq.failedOnly ? false : undefined }
    if (more && audit.value.length) q.beforeId = audit.value.at(-1).id
    const { items } = await authApi.listAudit(q)
    audit.value = more ? [...audit.value, ...items] : items
    aMore.value = items.length === PAGE
  } catch (e) {
    aError.value = e.message
  } finally {
    aBusy.value = false
  }
}
watch(aq, () => loadAudit())
// 切到审计页签时刷新：期间在用户页签上的操作也会出现
watch(tab, (t) => t === 'audit' && loadAudit())

const val = (k, v) => (v === null || v === undefined ? '空' : k === 'role' ? roleLabel(v) : k === 'dept' ? deptName(v) : k === 'disabled' ? (v ? '是' : '否') : v)

function detail(a) {
  const d = a.detail ?? {}
  if (d.reason) return REASON[d.reason] ?? d.reason
  if (a.action.startsWith('incident.')) {
    if (!a.ok) return d.message ?? d.error
    const s = [`${STATUS_META[d.from]?.label ?? d.from} → ${STATUS_META[d.to]?.label ?? d.to}`]
    if (d.dept) s.push(`派往 ${deptName(d.dept)}`)
    return s.join('，')
  }
  if (a.action === 'user.update' && d.changes) {
    return Object.entries(d.changes)
      .map(([k, c]) => `${FIELD[k] ?? k}：${val(k, c.from)} → ${val(k, c.to)}`)
      .join('；')
  }
  if (a.action === 'user.create') return `${d.username}，${roleLabel(d.role)}${d.dept ? '，' + deptName(d.dept) : ''}`
  if (a.action === 'user.reset_password') return d.username
  if (a.action.startsWith('ingest.')) return `HTTP ${d.status}${d.count !== undefined ? `，${d.count} 条` : ''}`
  return ''
}

const usersById = computed(() => Object.fromEntries(users.value.map((u) => [u.id, u])))

onMounted(() => {
  if (MOCK) return
  loadUsers()
  loadAudit()
})
</script>

<template>
  <Modal title="系统管理" en="ADMIN" width="min(1080px, 96vw)" @close="close()">
    <div v-if="MOCK" class="adm-note">
      演示模式（未接入后端）没有用户管理和审计日志。请以 <code>VITE_DATA_SOURCE=ws</code> 连接后端后使用，见 docs/API.md。
    </div>

    <template v-else>
      <div class="adm-tabs">
        <button :class="{ on: tab === 'users' }" @click="tab = 'users'">用户管理<em>{{ users.length }}</em></button>
        <button :class="{ on: tab === 'audit' }" @click="tab = 'audit'">审计日志</button>
      </div>

      <!-- ============ 用户 ============ -->
      <div v-show="tab === 'users'">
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

      <!-- ============ 审计 ============ -->
      <div v-show="tab === 'audit'">
        <div class="adm-bar">
          <div class="adm-seg">
            <button v-for="f in AUDIT_FILTERS" :key="f.id" :class="{ on: aq.action === f.id }" @click="aq.action = f.id">{{ f.label }}</button>
          </div>
          <label class="adm-check"><input v-model="aq.failedOnly" type="checkbox" /> 只看失败 / 被拒绝</label>
          <span class="grow" />
          <button class="adm-btn ghost" :disabled="aBusy" @click="loadAudit()">刷新</button>
        </div>
        <div v-if="aError" class="adm-error">{{ aError }}</div>
        <table class="adm-table audit">
          <thead>
            <tr>
              <th>时间</th>
              <th>操作人</th>
              <th>动作</th>
              <th>对象</th>
              <th>结果</th>
              <th>详情</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in audit" :key="a.id" :class="{ fail: !a.ok }">
              <td class="nowrap">{{ fmt(a.at) }}</td>
              <td>
                {{ a.actorName ?? '—' }}<small v-if="a.role">{{ roleLabel(a.role) }}</small>
              </td>
              <td>{{ ACTION_TEXT[a.action] ?? a.action }}</td>
              <td class="mono">{{ usersById[a.target]?.username ?? a.target ?? '' }}</td>
              <td><span class="adm-state" :class="a.ok ? 'ok' : 'off'">{{ a.ok ? '成功' : '失败' }}</span></td>
              <td>{{ detail(a) }}</td>
              <td class="mono">{{ a.ip }}</td>
            </tr>
            <tr v-if="!audit.length && !aBusy">
              <td colspan="7" class="adm-empty">暂无记录</td>
            </tr>
          </tbody>
        </table>
        <button v-if="aMore" class="adm-btn ghost adm-more" :disabled="aBusy" @click="loadAudit(true)">加载更早的记录</button>
        <p class="adm-hint">审计日志按服务端 AUDIT_RETAIN_DAYS 保留（默认 180 天，满足《网络安全法》日志留存不少于六个月的要求）。</p>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
.adm-note {
  font-size: 13px;
  line-height: 1.7;
  color: var(--txt-dim);
}
.adm-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
}
.adm-tabs button,
.adm-seg button {
  padding: 6px 14px;
  font: inherit;
  font-size: 13px;
  color: var(--txt-dim);
  background: transparent;
  border: 1px solid var(--line-soft);
  cursor: pointer;
}
.adm-tabs button.on,
.adm-seg button.on {
  color: var(--cy);
  border-color: var(--cy);
  background: rgba(0, 229, 255, 0.08);
}
.adm-tabs em {
  font-style: normal;
  margin-left: 6px;
  opacity: 0.7;
}
.adm-seg {
  display: flex;
}
.adm-seg button + button {
  border-left: 0;
}
.adm-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.grow {
  flex: 1;
}
.adm-hint {
  font-size: 11px;
  color: var(--txt-dim);
  line-height: 1.6;
}
.adm-btn {
  padding: 6px 14px;
  font: inherit;
  font-size: 13px;
  color: #001018;
  background: linear-gradient(180deg, #4ff0ff, #00b8d4);
  border: 0;
  cursor: pointer;
  white-space: nowrap;
}
.adm-btn.ghost {
  color: var(--txt);
  background: transparent;
  border: 1px solid var(--line);
}
.adm-btn:disabled {
  opacity: 0.5;
}
.adm-more {
  display: block;
  margin: 10px auto;
}
.adm-check {
  font-size: 12px;
  color: var(--txt-dim);
  display: flex;
  align-items: center;
  gap: 4px;
}
.adm-create {
  display: grid;
  grid-template-columns: 1.3fr 1fr 0.8fr 1.1fr 1.3fr auto;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px;
  border: 1px dashed var(--line);
}
.adm-create input,
.adm-create select,
.adm-in {
  width: 100%;
  padding: 6px 8px;
  font: inherit;
  font-size: 13px;
  color: var(--txt-key);
  background: rgba(0, 20, 36, 0.8);
  border: 1px solid var(--line);
  outline: none;
}
.adm-error {
  margin-bottom: 10px;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--red);
  background: rgba(255, 92, 122, 0.08);
  border-left: 2px solid var(--red);
}
.adm-secret {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
  padding: 10px 12px;
  font-size: 13px;
  background: rgba(255, 211, 92, 0.08);
  border-left: 2px solid var(--gold);
}
.adm-secret > div {
  flex: 1;
}
.adm-secret code {
  font-size: 16px;
  color: var(--gold);
  user-select: all;
  letter-spacing: 0.05em;
}
.adm-secret small {
  display: block;
  margin-top: 4px;
  color: var(--txt-dim);
}
.adm-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.adm-table th {
  text-align: left;
  font-weight: normal;
  font-size: 12px;
  color: var(--txt-dim);
  padding: 6px 8px;
  border-bottom: 1px solid var(--line);
}
.adm-table td {
  padding: 7px 8px;
  border-bottom: 1px solid var(--line-soft);
  vertical-align: middle;
}
.adm-table tr.off td {
  opacity: 0.55;
}
.adm-table tr.fail td {
  background: rgba(255, 92, 122, 0.04);
}
.adm-table small {
  margin-left: 6px;
  font-size: 11px;
  color: var(--txt-dim);
}
.adm-table .mono {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12px;
  color: var(--txt-dim);
}
.adm-table .nowrap {
  white-space: nowrap;
}
.adm-me {
  margin-left: 6px;
  padding: 0 5px;
  font-size: 11px;
  color: var(--cy);
  border: 1px solid var(--cy-dim);
}
.adm-state {
  font-size: 12px;
  padding: 1px 6px;
  border: 1px solid currentColor;
}
.adm-state.ok {
  color: var(--green);
}
.adm-state.warn {
  color: var(--gold);
}
.adm-state.off {
  color: var(--red);
}
.adm-ops {
  white-space: nowrap;
}
.adm-ops button {
  margin-right: 6px;
  padding: 3px 8px;
  font: inherit;
  font-size: 12px;
  color: var(--cy);
  background: transparent;
  border: 1px solid var(--line-soft);
  cursor: pointer;
}
.adm-ops button:hover:not(:disabled) {
  border-color: var(--cy);
}
.adm-ops button.danger {
  color: var(--red);
}
.adm-ops button:disabled {
  opacity: 0.5;
}
.adm-empty {
  text-align: center;
  color: var(--txt-dim);
  padding: 24px;
}
</style>
