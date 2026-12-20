<script setup>
/**
 * 巡查上报：紧急程度、描述、现场照片、位置 → 进入「待发送」队列。
 * 提交后进入「待派单」，指挥中心大屏上实时出现，走阶段 2 的处置流程。
 */
import { reactive, ref } from 'vue'

import PhotoPicker from './PhotoPicker.vue'
import LocationField from './LocationField.vue'
import { useOutbox } from './outbox.js'
import { newPatrolId } from '@/data/patrol.js'
import { CITY_PKG } from '@/data/city.js'

const props = defineProps({ user: { type: Object, required: true } })
const emit = defineEmits(['done'])
const outbox = useOutbox()

const QUICK = ['井盖缺失', '道路积水', '违章停车', '垃圾堆放', '占道经营', '设施损坏', '树木倒伏', '路灯不亮']

const form = reactive({ level: 'warn', text: '', photos: [], location: null })
const error = ref('')

const stamp = () => [
  new Date().toLocaleString('zh-CN', { hour12: false }),
  `${props.user.name} · ${CITY_PKG.name}巡查`,
  form.location && `${form.location.lnglat[0].toFixed(5)}, ${form.location.lnglat[1].toFixed(5)}`,
]

function addTag(t) {
  form.text = form.text.includes(t) ? form.text : form.text ? `${t}：${form.text}` : `${t}，`
}

function submit() {
  error.value = ''
  const text = form.text.trim().replace(/[，,：:]$/, '')
  if (!text) return (error.value = '请填写事件描述')
  if (!form.location) return (error.value = '请定位，或在地图上选点')
  outbox.enqueue({
    kind: 'report',
    title: `上报：${text.slice(0, 20)}`,
    photos: [...form.photos],
    payload: { id: newPatrolId(), level: form.level, text, lnglat: form.location.lnglat, location: form.location },
  })
  Object.assign(form, { level: 'warn', text: '', photos: [] })
  emit('done')
}
</script>

<template>
  <form class="m-form" @submit.prevent="submit">
    <label class="m-field">
      <span class="m-label">紧急程度</span>
      <div class="m-seg">
        <button type="button" :class="{ on: form.level === 'warn' }" @click="form.level = 'warn'">一般（24 小时）</button>
        <button type="button" class="bad" :class="{ on: form.level === 'bad' }" @click="form.level = 'bad'">紧急（2 小时）</button>
      </div>
    </label>

    <div class="m-field">
      <span class="m-label">事件描述</span>
      <div class="m-tags">
        <button v-for="t in QUICK" :key="t" type="button" class="m-tag" @click="addTag(t)">{{ t }}</button>
      </div>
      <textarea v-model="form.text" rows="3" maxlength="500" placeholder="现场情况、影响范围、是否需要协同…" />
    </div>

    <div class="m-field">
      <span class="m-label">现场照片 <small>（自动压上时间、人员、位置水印）</small></span>
      <PhotoPicker v-model="form.photos" :stamp="stamp" />
    </div>

    <div class="m-field">
      <span class="m-label">事件位置</span>
      <LocationField v-model="form.location" />
    </div>

    <p v-if="error" class="m-err">{{ error }}</p>
    <button type="submit" class="m-btn primary block">提交上报</button>
    <p class="m-hint">没有网络时先存在手机上，恢复后自动发送。</p>
  </form>
</template>
