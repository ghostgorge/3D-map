<script setup>
/**
 * 跟随鼠标的悬浮提示：显示当前射线命中的对象名称与摘要
 */
import { computed } from 'vue'
import { useCityStore } from '@/composables/useCityStore.js'

const { state } = useCityStore()

const tip = computed(() => state.hovered)

const style = computed(() => ({
  left: state.hoverX + 'px',
  top: state.hoverY + 'px',
}))
</script>

<template>
  <div v-if="tip" class="hover-tip" :style="style">
    {{ tip.name }}
    <em v-if="tip.sub">{{ tip.sub }}</em>
  </div>
</template>
