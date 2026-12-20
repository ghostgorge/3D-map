<script setup>
/**
 * 拍照 / 选图：压缩成 JPEG、压上水印，以 data URL 列表的形式 v-model 出去。
 * 照片在这里不上传，提交时随「待发送」队列一起发（见 outbox.js）。
 */
import { ref } from 'vue'

import { ATTACHMENT_LIMITS } from '@/data/patrol.js'
import { compressPhoto, dataUrlBytes } from './device.js'

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  // 水印文字（每次拍照时调用，拿当时的时间和位置）
  stamp: { type: Function, default: () => [] },
  max: { type: Number, default: ATTACHMENT_LIMITS.perStep },
})
const emit = defineEmits(['update:modelValue'])

const busy = ref(false)
const error = ref('')
const input = ref(null)
const big = ref(null)

async function onFiles(e) {
  const files = [...(e.target.files ?? [])].slice(0, props.max - props.modelValue.length)
  e.target.value = ''
  if (!files.length) return
  busy.value = true
  error.value = ''
  const out = [...props.modelValue]
  for (const f of files) {
    try {
      let url = await compressPhoto(f, { stamp: props.stamp() })
      // 极少数超大、细节很多的照片压一次还超限：再降一档
      if (dataUrlBytes(url) > ATTACHMENT_LIMITS.maxBytes) url = await compressPhoto(f, { maxSide: 1200, quality: 0.6, stamp: props.stamp() })
      out.push(url)
    } catch (err) {
      error.value = err.message
    }
  }
  emit('update:modelValue', out)
  busy.value = false
}

const removeAt = (i) => emit('update:modelValue', props.modelValue.filter((_, j) => j !== i))
</script>

<template>
  <div class="m-photos">
    <div v-for="(p, i) in modelValue" :key="i" class="m-thumb" @click="big = p">
      <img :src="p" alt="现场照片" />
      <button type="button" class="m-thumb-x" aria-label="删除照片" @click.stop="removeAt(i)">×</button>
    </div>
    <button v-if="modelValue.length < max" type="button" class="m-thumb m-thumb-add" :disabled="busy" @click="input.click()">
      <span>{{ busy ? '处理中…' : '＋ 拍照' }}</span>
    </button>
    <input ref="input" type="file" accept="image/*" capture="environment" multiple hidden @change="onFiles" />
  </div>
  <p v-if="error" class="m-err">{{ error }}</p>
  <div v-if="big" class="m-lightbox" @click="big = null"><img :src="big" alt="照片大图" /></div>
</template>
