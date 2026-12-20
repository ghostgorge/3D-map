<script setup>
/**
 * 事件处置中心（占右侧栏位置）
 *   列表：按状态分页签，超时 / 紧急置顶
 *   详情：基本信息、可执行的流转动作、处置时间线
 * 显示哪些动作 = workflow.js 的状态规则 ∩ roles.js 的角色规则；最终以服务端返回为准，
 * 非法操作、越权操作会显示服务端的错误信息。
 */
import { computed, reactive, ref, watch } from 'vue'

import { useIncidents } from '@/composables/useIncidents.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { ACTIONS, STATUSES, isOverdue } from '@/data/workflow.js'
import { DEPARTMENTS, DEPT_MAP, SOURCE_NAMES, defaultDept } from '@/data/org.js'
import { ROLES } from '@/data/roles.js'

const { ui, now, counts, list, selected, actions, actionHint, canWork, STATUS_META, closePanel, select, flyTo, backToList, act } = useIncidents()
const { data, attachmentUrl } = useDataStore()

const TABS = computed(() => [
  ...(canWork.value ? [{ id: 'mine', label: '待我处理', n: counts.value.mine }] : []),
  { id: 'active', label: '未办结', n: counts.value.active },
  ...STATUSES.map((s) => ({ id: s, label: STATUS_META[s].label, n: counts.value[s] })),
])

const SOURCE = SOURCE_NAMES

/* ---------- 现场照片（阶段 7 移动端回传） ---------- */
const bigPhoto = ref(null)
const photoUrls = (h) => (h.attachments ?? []).map((id) => ({ id, url: attachmentUrl(id) })).filter((p) => p.url)
const ACTION_LABEL = { report: '上报', sync: '外部同步', ...Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [k, a.label])) }

const fmtTime = (iso) =>
  iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'

function ago(iso) {
  const m = Math.max(0, Math.round((now.value - Date.parse(iso)) / 60_000))
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h} 小时前` : `${Math.floor(h / 24)} 天前`
}

/** 剩余时限 / 超时时长 */
function remain(e) {
  if (!e.deadline || e.status === 'closed') return null
  const ms = Date.parse(e.deadline) - now.value
  const abs = Math.abs(ms)
  const h = Math.floor(abs / 3600_000)
  const m = Math.round((abs % 3600_000) / 60_000)
  const txt = h ? `${h} 小时 ${m} 分` : `${m} 分钟`
  return ms < 0 ? { txt: `超时 ${txt}`, bad: true } : { txt: `剩余 ${txt}`, bad: ms < 30 * 60_000 }
}

/* ---------- 动作表单 ---------- */
const form = reactive({ action: null, dept: '', note: '' })
const pending = computed(() => (form.action ? ACTIONS[form.action] : null))

watch(
  () => ui.selectedId,
  () => {
    form.action = null
    form.note = ''
  },
)

function begin(a) {
  // 不需要参数的动作直接执行
  if (!a.needs?.length) return act(a.id)
  form.action = a.id
  form.note = ''
  form.dept = selected.value?.dept || defaultDept(selected.value?.source)
}

async function confirm() {
  const ok = await act(form.action, {
    dept: pending.value.needs.includes('dept') ? form.dept : undefined,
    note: form.note || undefined,
  })
  if (ok) form.action = null
}

const canSubmit = computed(() => {
  if (!pending.value) return false
  if (pending.value.needs.includes('dept') && !form.dept) return false
  if (pending.value.needs.includes('note') && !form.note.trim()) return false
  return true
})

const levelText = (lv) => (lv === 'bad' ? '紧急' : '一般')
</script>

<template>
  <aside class="inc">
    <section class="panel inc-panel">
      <div class="panel-title">
        事件处置中心
        <span class="en">INCIDENT CENTER</span>
        <button class="inc-x" title="关闭处置中心" @click="closePanel()">×</button>
      </div>

      <div class="inc-sum">
        <div>
          <b>{{ counts.active }}</b>
          <span>未办结</span>
        </div>
        <div :class="{ bad: counts.overdue }">
          <b>{{ counts.overdue }}</b>
          <span>已超时</span>
        </div>
        <div>
          <b>{{ data.metrics.disposalRate }}<i>%</i></b>
          <span>24h 处置率</span>
        </div>
      </div>

      <!-- ============ 列表 ============ -->
      <template v-if="!selected">
        <div class="inc-tabs">
          <button v-for="t in TABS" :key="t.id" :class="{ on: ui.tab === t.id }" @click="ui.tab = t.id">
            {{ t.label }}<em>{{ t.n }}</em>
          </button>
        </div>

        <div class="inc-list">
          <div v-if="!list.length" class="inc-empty">暂无事件</div>
          <button
            v-for="e in list"
            :key="e.id"
            class="inc-item"
            :data-id="e.id"
            :class="['lv-' + e.level, { overdue: isOverdue(e, now) }]"
            @click="select(e.id)"
          >
            <div class="inc-text">{{ e.text }}</div>
            <div class="inc-meta">
              <span class="chip" :style="{ color: STATUS_META[e.status].color }">{{ STATUS_META[e.status].label }}</span>
              <span>{{ SOURCE[e.source] ?? e.source }}</span>
              <span v-if="e.dept">{{ DEPT_MAP[e.dept]?.name }}</span>
              <span class="grow" />
              <span v-if="remain(e)?.bad" class="warn-txt">{{ remain(e).txt }}</span>
              <span v-else>{{ ago(e.time) }}</span>
            </div>
          </button>
        </div>
      </template>

      <!-- ============ 详情 ============ -->
      <template v-else>
        <div class="inc-detail-head">
          <button class="inc-back" @click="backToList()">‹ 返回列表</button>
          <button v-if="selected.pos" class="inc-back" @click="flyTo(selected)">◎ 定位</button>
        </div>

        <h4 class="inc-title" :class="'lv-' + selected.level">{{ selected.text }}</h4>
        <div class="inc-meta big">
          <span class="chip" :style="{ color: STATUS_META[selected.status].color }">{{ STATUS_META[selected.status].label }}</span>
          <span class="chip" :class="selected.level">{{ levelText(selected.level) }}</span>
          <span v-if="remain(selected)" :class="{ 'warn-txt': remain(selected).bad }">{{ remain(selected).txt }}</span>
        </div>

        <div class="kv-grid inc-kv">
          <div class="kv">
            <b>{{ SOURCE[selected.source] ?? selected.source }}</b>
            <span>来源</span>
          </div>
          <div class="kv">
            <b>{{ DEPT_MAP[selected.dept]?.name ?? '未派单' }}</b>
            <span>处置部门</span>
          </div>
          <div class="kv">
            <b>{{ fmtTime(selected.time) }}</b>
            <span>上报时间</span>
          </div>
          <div class="kv">
            <b>{{ fmtTime(selected.deadline) }}</b>
            <span>处置时限</span>
          </div>
        </div>

        <!-- 动作 -->
        <div v-if="actions.length" class="inc-actions">
          <template v-if="!pending">
            <button
              v-for="a in actions"
              :key="a.id"
              class="inc-btn"
              :class="{ danger: a.danger }"
              :disabled="ui.busy"
              @click="begin(a)"
            >
              {{ a.label }}
            </button>
          </template>
          <div v-else class="inc-form">
            <div class="inc-form-title">{{ pending.label }}</div>
            <select v-if="pending.needs.includes('dept')" v-model="form.dept">
              <option v-for="d in DEPARTMENTS" :key="d.id" :value="d.id">{{ d.name }}</option>
            </select>
            <textarea
              v-model="form.note"
              rows="2"
              maxlength="500"
              :placeholder="pending.needs.includes('note') ? '处理意见（必填）' : '处理意见（选填）'"
            />
            <div class="inc-form-btns">
              <button class="inc-btn" :class="{ danger: pending.danger }" :disabled="!canSubmit || ui.busy" @click="confirm()">
                确认{{ pending.label }}
              </button>
              <button class="inc-btn ghost" :disabled="ui.busy" @click="form.action = null">取消</button>
            </div>
          </div>
        </div>
        <div v-else-if="actionHint" class="inc-hint">{{ actionHint }}</div>
        <div v-if="ui.error" class="inc-error">{{ ui.error }}</div>

        <!-- 时间线 -->
        <div class="inc-sub">处置时间线</div>
        <ol class="inc-timeline">
          <li v-for="(h, i) in [...(selected.history ?? [])].reverse()" :key="i" :style="{ '--c': STATUS_META[h.to]?.color }">
            <div class="row">
              <b>{{ ACTION_LABEL[h.action] ?? h.action }}</b>
              <span>{{ SOURCE[h.actor] ?? h.actor }}<template v-if="ROLES[h.role]"> · {{ ROLES[h.role].label }}</template></span>
              <span class="grow" />
              <span class="t">{{ fmtTime(h.at) }}</span>
            </div>
            <div v-if="h.dept" class="note">派往 {{ DEPT_MAP[h.dept]?.name ?? h.dept }}</div>
            <div v-if="h.note" class="note">{{ h.note }}</div>
            <div v-if="h.location" class="note">📍 {{ h.location.by === 'gps' ? `现场定位 ±${h.location.accuracy ?? '?'} 米` : '地图选点' }}</div>
            <div v-if="photoUrls(h).length" class="inc-photos">
              <img v-for="p in photoUrls(h)" :key="p.id" :src="p.url" alt="现场照片" loading="lazy" @click="bigPhoto = p.url" />
            </div>
          </li>
          <li v-if="!selected.history?.length" class="note">无时间线记录（阶段 1 遗留数据）</li>
        </ol>
      </template>
    </section>
    <Teleport to="body">
      <div v-if="bigPhoto" class="inc-lightbox" @click="bigPhoto = null"><img :src="bigPhoto" alt="现场照片大图" /></div>
    </Teleport>
  </aside>
</template>
