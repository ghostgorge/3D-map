<script setup>
/**
 * 拾取与标签投影的驱动器。
 * 放在 TresCanvas 内部，负责：
 *   · 每帧做一次悬停射线检测 → 写入 store.hovered（驱动右下角悬浮提示）
 *   · 点击 → 按对象类型逐级下钻（片区 → L2，建筑/地标 → L3）
 *   · 把三维锚点投影成屏幕坐标供 HUD 渲染标签
 */
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { useLoop, useTresContext } from '@tresjs/core'

import { useCityStore } from '@/composables/useCityStore.js'
import { createPicker } from '@/composables/usePicking.js'
import { useIncidents } from '@/composables/useIncidents.js'
import { updateLabels } from '@/composables/useLabels.js'

const { state, setHovered, enterDistrict, selectEntity } = useCityStore()
const { select: selectIncident } = useIncidents()
const ctx = useTresContext()
const picker = shallowRef(null)

onMounted(() => {
  const dom = ctx.renderer.instance.domElement
  picker.value = createPicker({
    domElement: dom,
    getCamera: () => ctx.camera.activeCamera.value,
    onHover: (hit, screen, changed) => {
      // 有提示框时才更新坐标；命中目标变化时才回写 hovered。
      // 拖动时这两个条件基本都不成立，于是完全不触发 Vue 更新。
      if (hit) {
        state.hoverX = screen.x
        state.hoverY = screen.y
      }
      if (changed) setHovered(hit)
    },
    onSelect: (hit) => {
      if (!hit) return
      if (hit.kind === 'district') {
        enterDistrict(hit.id)
      } else if (hit.kind === 'incident') {
        selectIncident(hit.id) // 打开处置中心并飞过去
      } else {
        selectEntity(hit)
      }
    },
  })
})

onBeforeUnmount(() => picker.value?.dispose())

const { onBeforeRender } = useLoop()
onBeforeRender(({ camera }) => {
  picker.value?.update()

  const { width, height } = ctx.sizes
  updateLabels(camera?.value, width.value, height.value, (id) => {
    // 下钻到某片区后，隐藏其他片区的标签，避免遮挡
    if (id.startsWith('district:')) {
      return state.level === 'city'
    }
    return true
  })
})
</script>

<template><TresGroup /></template>
