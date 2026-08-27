<script setup>
/**
 * 层级 3 详情卡：点击建筑 / 地标 / 站点后弹出
 */
import { computed } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'

const { state, back } = useCityStore()

const item = computed(() =>
  state.level === 'entity' && state.selected?.metrics ? state.selected : null,
)
</script>

<template>
  <div v-if="item" class="detail-card">
    <div class="detail-head">
      <div>
        <h3>{{ item.name }}</h3>
        <div v-if="item.en" class="en2">{{ item.en }}</div>
      </div>
      <span v-if="item.tag" class="tag">{{ item.tag }}</span>
      <button class="close" title="返回上一层级" @click="back()">×</button>
    </div>
    <div class="detail-body">
      <p class="desc">{{ item.desc }}</p>
      <div class="kv-grid">
        <div v-for="m in item.metrics" :key="m.label" class="kv">
          <b>{{ m.value }}</b>
          <span>{{ m.label }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
