<script setup>
/**
 * 相机控制 + 层级飞行
 *
 * 直接实例化 three 的 OrbitControls（而不是 cientos 封装），
 * 这样可以完全掌控 target 的插值，实现“下钻到片区 / 单体”时的镜头推进。
 */
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useLoop, useTresContext } from '@tresjs/core'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import * as THREE from 'three'

import { useCityStore } from '@/composables/useCityStore.js'
import { CITY } from '@/data/city.js'

const { state, cameraGoal } = useCityStore()
const ctx = useTresContext()
const controls = shallowRef(null)

const goalPos = new THREE.Vector3(0, 118, 168)
const goalTarget = new THREE.Vector3(0, 0, 0)
let flying = false
let userTouched = false

onMounted(() => {
  const cam = ctx.camera.activeCamera.value
  const dom = ctx.renderer.instance.domElement
  if (!cam || !dom) return

  const c = new OrbitControls(cam, dom)
  c.enableDamping = true
  c.dampingFactor = 0.055
  c.rotateSpeed = 0.52
  c.zoomSpeed = 0.9
  c.panSpeed = 0.7
  c.screenSpacePanning = false
  c.minDistance = 12
  // 全域视角（城市包 camera.overview）要能整个装进视野：东昌府区辖域约 40km，对应 1100
  const ov = CITY.camera.overview
  c.maxDistance = Math.max(1100, Math.hypot(...ov.pos.map((v, i) => v - ov.target[i])) * 0.95)
  // 不允许翻到地面以下，也不允许完全俯视（保留一点透视）
  c.maxPolarAngle = Math.PI * 0.475
  c.minPolarAngle = Math.PI * 0.06
  c.autoRotateSpeed = 0.26
  c.target.set(0, 0, 0)
  c.update()

  // 用户一操作就中断当前飞行，把控制权还给鼠标
  c.addEventListener('start', () => {
    flying = false
    userTouched = true
    state.autoRotate = false
  })

  controls.value = c
  // 让 Tres 上下文也持有 controls（部分 cientos 组件会读取）
  ctx.controls.value = c
})

onBeforeUnmount(() => controls.value?.dispose())

/**
 * 地下透视模式下放开俯角限制，让镜头能压到接近地平线甚至略低于地面，
 * 否则管线永远只能从上往下看，读不出埋深的层次。
 */
watch(
  () => state.layers.underground,
  (on) => {
    const c = controls.value
    if (!c) return
    c.maxPolarAngle = on ? Math.PI * 0.62 : Math.PI * 0.475
    c.minDistance = on ? 6 : 12
  },
)

/* 层级变化 → 启动镜头飞行 */
watch(
  cameraGoal,
  (g) => {
    goalPos.set(g.pos[0], g.pos[1], g.pos[2])
    goalTarget.set(g.target[0], g.target[1], g.target[2])
    flying = true
    userTouched = false
  },
  { immediate: true },
)

const { onBeforeRender } = useLoop()
onBeforeRender(({ delta, camera }) => {
  const c = controls.value
  // 循环上下文里的 camera 是 ComputedRef，不是相机本身
  const cam = camera?.value
  if (!c || !cam) return

  c.autoRotate = state.autoRotate && !flying

  if (flying) {
    // 指数收敛，帧率无关
    const k = 1 - Math.pow(0.0016, delta)
    cam.position.lerp(goalPos, k)
    c.target.lerp(goalTarget, k)
    if (cam.position.distanceTo(goalPos) < 0.6 && c.target.distanceTo(goalTarget) < 0.4) {
      flying = false
      if (state.level === 'city' && !userTouched) state.autoRotate = true
    }
  }

  c.update()
})

defineExpose({ controls })
</script>

<template><TresGroup /></template>
