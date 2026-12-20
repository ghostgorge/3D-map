<script setup>
/**
 * 位置：手机定位（GPS，需要 HTTPS）+ 离线小地图（城市包矢量底图，不依赖外网和瓦片服务）。
 * 定位不了时在地图上点一下选点。v-model = { lnglat, accuracy?, by: 'gps' | 'pick' } | null
 */
import { computed, onMounted, ref } from 'vue'

import MapPicker from '@/components/admin/MapPicker.vue'
import { lngLatToScene, sceneToLngLat, METERS_PER_UNIT } from '@/gis/projection.js'
import { locate } from './device.js'

const props = defineProps({
  modelValue: { type: Object, default: null },
  // 另外要画的点（如工单位置）
  markers: { type: Array, default: () => [] },
  // 进入时自动定位一次
  auto: { type: Boolean, default: true },
  pickable: { type: Boolean, default: true },
})
const emit = defineEmits(['update:modelValue'])

const busy = ref(false)
const error = ref('')
const map = ref(null)
const picking = ref(false)

const pos = computed(() => (props.modelValue ? lngLatToScene(...props.modelValue.lnglat) : null))
const center = computed(() => pos.value ?? props.markers[0]?.pos ?? [0, 0])
const allMarkers = computed(() => [
  ...props.markers,
  ...(pos.value && props.modelValue.by === 'gps'
    ? [{ id: 'me', pos: pos.value, color: '#2ea7ff', label: '我的位置', ring: (props.modelValue.accuracy ?? 0) / METERS_PER_UNIT }]
    : []),
])

async function gps() {
  busy.value = true
  error.value = ''
  try {
    const loc = await locate()
    emit('update:modelValue', loc)
    map.value?.centerOn(lngLatToScene(...loc.lnglat))
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

function onPick([x, z]) {
  const [lng, lat] = sceneToLngLat(x, z)
  emit('update:modelValue', { lnglat: [+lng.toFixed(6), +lat.toFixed(6)], by: 'pick' })
  picking.value = false
}

onMounted(() => {
  if (props.auto && !props.modelValue) gps()
})

const label = computed(() => {
  const v = props.modelValue
  if (!v) return '未定位'
  const ll = `${v.lnglat[0].toFixed(5)}, ${v.lnglat[1].toFixed(5)}`
  return v.by === 'gps' ? `GPS ${ll}（±${v.accuracy ?? '?'} 米）` : `地图选点 ${ll}`
})
defineExpose({ gps })
</script>

<template>
  <div class="m-loc">
    <div class="m-loc-bar">
      <span class="m-loc-label" :class="{ dim: !modelValue }">{{ label }}</span>
      <button type="button" class="m-btn sm" :disabled="busy" @click="gps">{{ busy ? '定位中…' : '定位' }}</button>
      <button v-if="pickable" type="button" class="m-btn sm" :class="{ on: picking }" @click="picking = !picking">
        {{ picking ? '取消选点' : '地图选点' }}
      </button>
    </div>
    <p v-if="error" class="m-err">{{ error }}</p>
    <div class="m-loc-map">
      <MapPicker
        ref="map"
        :center="center"
        :span="40"
        :markers="allMarkers"
        :draft-pos="modelValue?.by === 'pick' ? pos : null"
        :pickable="picking"
        :show-legend="false"
        @pick="onPick"
      />
    </div>
  </div>
</template>
