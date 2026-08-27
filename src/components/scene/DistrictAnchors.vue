<script setup>
/**
 * 为七大片区注册屏幕标签锚点（层级 1 的主要交互入口）。
 * 标签本身由 HUD 层的 SceneLabels.vue 用 DOM 渲染。
 */
import { onBeforeUnmount } from 'vue'
import { DISTRICTS } from '@/data/city.js'
import { clearLabels, registerLabel } from '@/composables/useLabels.js'

for (const d of DISTRICTS) {
  registerLabel(`district:${d.id}`, [d.center[0], 9, d.center[1]], d, {
    kind: 'district',
    maxDist: 520,
  })
}

onBeforeUnmount(() => clearLabels('district:'))
</script>

<template><TresGroup /></template>
