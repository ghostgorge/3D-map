<script setup>
/** 审计日志（仅管理员）：按类型 / 结果筛选，向前翻页 */
import { computed, onMounted, reactive, ref, watch } from 'vue'

import { MOCK, useAuth } from '@/composables/useAuth.js'
import { authApi } from '@/data-source/authApi.js'
import { DEPARTMENTS, DEPT_MAP } from '@/data/org.js'
import { ROLES, ROLE_IDS, needsDept } from '@/data/roles.js'
import { ACTIONS, STATUS_META } from '@/data/workflow.js'
import { fmtTime as fmt, roleLabel, deptName } from './format.js'
import './admin.css'
import { KIND_META } from '@/data/siteConfig.js'

const { session } = useAuth()

// 审计对象是用户 id 时显示用户名
const users = ref([])
/* ======================= 审计 ======================= */
const AUDIT_FILTERS = [
  { id: '', label: '全部' },
  { id: 'auth', label: '登录' },
  { id: 'incident', label: '工单' },
  { id: 'user', label: '用户管理' },
  { id: 'ingest', label: '外部写入' },
  { id: 'config', label: '配置后台' },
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
  'config.update': '修改配置',
  'config.reset': '恢复默认',
  'config.delete': '删除配置',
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
  if (a.action.startsWith('config.')) {
    if (!a.ok) return d.message
    const name = d.name ?? d.after?.name ?? d.before?.name ?? d.id
    const kind = KIND_META[d.kind]?.label ?? d.kind
    if (a.action === 'config.update') {
      const keys = Object.keys(d.after ?? {})
      return `${kind}「${name}」${d.created ? '新增' : ''}${keys.length ? '：' + keys.join('、') : ''}`
    }
    return `${kind}「${name}」`
  }
  if (a.action.startsWith('ingest.')) return `HTTP ${d.status}${d.count !== undefined ? `，${d.count} 条` : ''}`
  return ''
}


const usersById = computed(() => Object.fromEntries(users.value.map((u) => [u.id, u])))

onMounted(async () => {
  if (MOCK) return
  loadAudit()
  users.value = (await authApi.listUsers().catch(() => ({ items: [] }))).items
})
defineExpose({ reload: () => loadAudit() })
</script>

<template>
  <div v-if="MOCK" class="adm-note">演示模式（未接入后端）没有审计日志。请以 <code>VITE_DATA_SOURCE=ws</code> 连接后端后使用，见 docs/API.md。</div>
  <div class="adm-pane">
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
