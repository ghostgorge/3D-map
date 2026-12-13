<script setup>
/**
 * 图层容器：首次打开时才挂载，之后开关只切换 visible，不再销毁重建。
 *
 * 原先用 v-if 直接卸载组件，每次重新打开都要：
 *   · 重新生成几何与实例数据（建筑约 1.8 万栋）
 *   · 重新编译着色器 —— 材质 dispose 后 three 会释放对应的 program，
 *     再打开时重新编译；在 Windows（ANGLE → D3D）上复杂着色器动辄几十上百毫秒
 * 这就是开关图层时的卡顿。改为常驻后只有第一次打开有开销。
 *
 * 隐藏的子树不会被渲染（three 跳过 visible=false 的整棵子树），
 * 也不会被拾取（usePicking 会逐级检查祖先 visible），
 * 逐帧动画通过 useLayerActive() 自行跳过。
 */
import { provide, ref, toRef, watch } from 'vue'
import { LAYER_ACTIVE } from '@/composables/useLayerActive.js'

const props = defineProps({
  on: { type: Boolean, required: true },
})

const mounted = ref(props.on)
watch(
  () => props.on,
  (v) => {
    if (v) mounted.value = true
  },
)

provide(LAYER_ACTIVE, toRef(props, 'on'))
</script>

<template>
  <TresGroup v-if="mounted" :visible="on">
    <slot />
  </TresGroup>
</template>
