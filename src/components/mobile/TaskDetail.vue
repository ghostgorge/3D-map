<script setup>
/**
 * 工单详情：基本信息、位置、现场照片、时间线，以及当前用户能做的动作。
 * 能做什么 = workflow.js 的状态规则 ∩ roles.js 的角色规则（与大屏一致），最终以服务端为准。
 * 签收、提交时自动附上当时的定位；提交（回传）可带现场照片。
 */
import { computed, reactive, ref, watch } from 'vue'

import PhotoPicker from './PhotoPicker.vue'
import LocationField from './LocationField.vue'
import { useOutbox } from './outbox.js'
import { ACTIONS, STATUS_META, availableActions } from '@/data/workflow.js'
import { DEPARTMENTS, DEPT_MAP, SOURCE_NAMES, defaultDept } from '@/data/org.js'
import { canAct } from '@/data/roles.js'
import { eventAttachments } from '@/data/patrol.js'
import { useDataStore } from '@/composables/useDataStore.js'
import { CITY_PKG } from '@/data/city.js'
import { ago, fmtTime, remain } from './format.js'

const props = defineProps({
  event: { type: Object, required: true },
  user: { type: Object, required: true },
  now: { type: Number, required: true },
})
const emit = defineEmits(['back'])
const outbox = useOutbox()
const { attachmentUrl } = useDataStore()

const ACTION_LABEL = { report: '上报', sync: '外部同步', ...Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [k, a.label])) }
const LEVEL = { bad: '紧急', warn: '一般', info: '动态' }

const actions = computed(() => availableActions(props.event).filter((a) => canAct(props.user, props.event, a.id)))
const queued = computed(() => outbox.pendingFor(props.event.id))
const photos = computed(() => eventAttachments(props.event).map((id) => ({ id, url: attachmentUrl(id) })).filter((p) => p.url))
const big = ref(null)

const form = reactive({ action: null, note: '', dept: '', photos: [], location: null })
const def = computed(() => (form.action ? ACTIONS[form.action] : null))
// 回传类动作：要定位、可以拍照
const fieldAction = computed(() => ['accept', 'submit'].includes(form.action))
const error = ref('')

watch(
  () => props.event.id,
  () => Object.assign(form, { action: null, note: '', photos: [], location: null }),
)

function open(id) {
  error.value = ''
  Object.assign(form, { action: id, note: '', dept: defaultDept(props.event.source), photos: [] })
}

const stamp = () => [
  new Date().toLocaleString('zh-CN', { hour12: false }),
  `${props.user.name} · ${CITY_PKG.name} · 工单 ${props.event.id.slice(-6)}`,
  form.location && `${form.location.lnglat[0].toFixed(5)}, ${form.location.lnglat[1].toFixed(5)}`,
]

function confirm() {
  const a = def.value
  error.value = ''
  if (a.needs?.includes('note') && !form.note.trim()) return (error.value = '请填写处理意见')
  if (a.needs?.includes('dept') && !form.dept) return (error.value = '请选择处置部门')
  const params = {
    ...(form.note.trim() && { note: form.note.trim() }),
    ...(form.action === 'dispatch' && { dept: form.dept }),
    ...(fieldAction.value && form.location && { location: form.location }),
  }
  outbox.enqueue({
    kind: 'act',
    title: `${a.label}：${props.event.text.slice(0, 18)}`,
    photos: fieldAction.value ? [...form.photos] : [],
    payload: { eventId: props.event.id, action: form.action, params },
  })
  form.action = null
}

const eventMarker = computed(() =>
  props.event.pos ? [{ id: 'ev', pos: props.event.pos, color: props.event.level === 'bad' ? '#ff5c7a' : '#ffb454', label: '事件位置', size: 6 }] : [],
)
</script>

<template>
  <section class="m-detail">
    <header class="m-sub">
      <button class="m-back" @click="emit('back')">‹ 返回</button>
      <span class="m-chip" :style="{ color: STATUS_META[event.status].color, borderColor: STATUS_META[event.status].color }">
        {{ STATUS_META[event.status].label }}
      </span>
    </header>

    <div class="m-card">
      <div class="m-row">
        <span class="m-level" :class="event.level">{{ LEVEL[event.level] }}</span>
        <span class="m-dim">{{ SOURCE_NAMES[event.source] ?? event.source }} · {{ ago(event.time, now) }}</span>
      </div>
      <h2 class="m-title">{{ event.text }}</h2>
      <div class="m-kv">
        <span>上报时间</span><b>{{ fmtTime(event.time) }}</b>
        <template v-if="event.reporter"><span>上报人</span><b>{{ event.reporter.name }}</b></template>
        <span>处置部门</span><b>{{ DEPT_MAP[event.dept]?.name ?? '—' }}</b>
        <template v-if="remain(event, now)">
          <span>时限</span><b :class="{ bad: remain(event, now).bad }">{{ remain(event, now).txt }}</b>
        </template>
      </div>
    </div>

    <!-- 动作 -->
    <div v-if="queued" class="m-card m-queued">
      「{{ ACTION_LABEL[queued.payload.action] }}」待发送：{{ queued.error || '正在提交…' }}
    </div>
    <div v-else-if="actions.length && !form.action" class="m-actions">
      <button v-for="a in actions" :key="a.id" class="m-btn" :class="{ primary: !a.danger, danger: a.danger }" @click="open(a.id)">
        {{ a.id === 'submit' ? '拍照回传 · 提交办结' : a.label }}
      </button>
    </div>

    <div v-if="form.action" class="m-card m-form">
      <h3>{{ def.label }}</h3>
      <label v-if="form.action === 'dispatch'" class="m-field">
        <span class="m-label">处置部门</span>
        <select v-model="form.dept">
          <option v-for="d in DEPARTMENTS" :key="d.id" :value="d.id">{{ d.name }}</option>
        </select>
      </label>
      <label v-if="def.needs?.includes('note') || fieldAction" class="m-field">
        <span class="m-label">{{ form.action === 'submit' ? '处置结果' : '处理意见' }}{{ def.needs?.includes('note') ? '' : '（选填）' }}</span>
        <textarea v-model="form.note" rows="3" maxlength="500" :placeholder="form.action === 'submit' ? '做了什么、现场恢复情况' : ''" />
      </label>
      <div v-if="form.action === 'submit'" class="m-field">
        <span class="m-label">现场照片（处置后）</span>
        <PhotoPicker v-model="form.photos" :stamp="stamp" />
      </div>
      <div v-if="fieldAction" class="m-field">
        <span class="m-label">我的位置</span>
        <LocationField v-model="form.location" :markers="eventMarker" :pickable="false" />
      </div>
      <p v-if="error" class="m-err">{{ error }}</p>
      <div class="m-actions">
        <button class="m-btn" @click="form.action = null">取消</button>
        <button class="m-btn" :class="def.danger ? 'danger' : 'primary'" @click="confirm">确认{{ def.label }}</button>
      </div>
    </div>

    <!-- 位置 -->
    <div v-if="!form.action && event.pos" class="m-card m-card-map">
      <LocationField :model-value="null" :markers="eventMarker" :auto="false" :pickable="false" />
    </div>

    <!-- 照片 -->
    <div v-if="photos.length" class="m-card">
      <h3>现场照片</h3>
      <div class="m-photos">
        <div v-for="p in photos" :key="p.id" class="m-thumb" @click="big = p.url"><img :src="p.url" alt="现场照片" loading="lazy" /></div>
      </div>
    </div>

    <!-- 时间线 -->
    <div class="m-card">
      <h3>处置时间线</h3>
      <ol class="m-timeline">
        <li v-for="(h, i) in [...(event.history ?? [])].reverse()" :key="i">
          <div class="m-row">
            <b>{{ ACTION_LABEL[h.action] ?? h.action }}</b>
            <span class="m-dim">{{ fmtTime(h.at) }}</span>
          </div>
          <div class="m-dim">
            {{ SOURCE_NAMES[h.actor] ?? h.actor }}<template v-if="h.dept"> → {{ DEPT_MAP[h.dept]?.name ?? h.dept }}</template>
            <template v-if="h.attachments?.length"> · 📷 {{ h.attachments.length }}</template>
            <template v-if="h.location"> · 📍{{ h.location.by === 'gps' ? '定位' : '选点' }}</template>
          </div>
          <p v-if="h.note" class="m-note">{{ h.note }}</p>
        </li>
      </ol>
    </div>
    <div v-if="big" class="m-lightbox" @click="big = null"><img :src="big" alt="照片大图" /></div>
  </section>
</template>
