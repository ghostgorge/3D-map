import { inject, ref } from 'vue'

/**
 * 图层是否处于显示状态（由 LayerSlot 提供）。
 *
 * 图层只在第一次打开时创建，之后开关只切换 visible：
 * 隐藏期间组件仍然挂载，所以逐帧回调要自己判断一下，
 * 别在看不见的东西上浪费 CPU（车流 1200 辆车每帧都要算位置）。
 * 不在 LayerSlot 里使用时恒为 true。
 */
export const LAYER_ACTIVE = Symbol('layerActive')

const ALWAYS = ref(true)

export function useLayerActive() {
  return inject(LAYER_ACTIVE, ALWAYS)
}
