<script setup>
/**
 * 建筑楼宇图层（层级 2 / 3 的主体）
 *
 * 每个片区一个 InstancedMesh，共约 1.8 万实例：
 *   · 片区色调 + 底部辉光渐变 + 楼层横纹 + 棱边高光
 *   · 入场时错峰“拔地而起”
 *   · 周期性的上升扫描带
 *   · 下钻到某片区时，其余片区整体压暗
 *   · 点击单栋楼进入层级 3，返回楼栋详情
 */
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { DISTRICTS, DISTRICT_MAP, generateBuildings } from '@/data/city.js'
import { createBuildingMaterial, ClockBus } from '@/three/shaders.js'
import { useCityStore } from '@/composables/useCityStore.js'
import { registerPickable } from '@/composables/usePicking.js'
import { accelerateInstancedRaycast } from '@/three/instancedRaycast.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const { state } = useCityStore()
const bus = new ClockBus()
const root = new THREE.Group()

const groups = generateBuildings()
const meshes = [] // { id, mesh, mat, items }

const boxGeo = new THREE.BoxGeometry(1, 1, 1)
const dummy = new THREE.Object3D()
const tint = new THREE.Color()

/**
 * 垂直夸张系数。
 * 10km × 10km 的场景里，200m 的楼只有 4 个单位高，俯视下几乎是一张平面图。
 * 城市可视化的通行做法是把竖向拉高 2~3 倍来还原“天际线”的观感；
 * 面板与详情卡里显示的高度/层数仍取真实值，不受此系数影响。
 */
const VE = 2.4

let totalCount = 0

for (const d of DISTRICTS) {
  const items = groups[d.id]
  if (!items?.length) continue
  totalCount += items.length

  const mat = bus.add(createBuildingMaterial())
  const geo = boxGeo.clone()

  const aHeight = new Float32Array(items.length)
  const aTint = new Float32Array(items.length * 3)
  const aDelay = new Float32Array(items.length)
  const aId = new Float32Array(items.length)
  const aEnergy = new Float32Array(items.length)

  const mesh = new THREE.InstancedMesh(geo, mat, items.length)
  mesh.frustumCulled = false
  mesh.renderOrder = 10

  const base = new THREE.Color(d.color)
  const accent = new THREE.Color(d.accent)

  items.forEach((b, i) => {
    const vh = b.h * VE
    dummy.position.set(b.x, vh / 2, b.z)
    dummy.rotation.set(0, b.rot, 0)
    dummy.scale.set(b.w, vh, b.d)
    dummy.updateMatrix()
    mesh.setMatrixAt(i, dummy.matrix)

    aHeight[i] = vh
    // 楼越高越偏 accent 色，形成天际线色阶
    const k = Math.min(1, b.h / d.heightRange[1])
    tint
      .copy(base)
      .lerp(accent, k * 0.75)
      .multiplyScalar(0.55 + k * 0.6)
    aTint[i * 3] = tint.r
    aTint[i * 3 + 1] = tint.g
    aTint[i * 3 + 2] = tint.b

    // 由片区中心向外扩散生长
    const dist = Math.hypot(b.x - d.center[0], b.z - d.center[1])
    aDelay[i] = Math.min(0.72, dist / 150 + Math.random() * 0.12)
    aId[i] = i

    // 能耗强度 = 日均能耗 / 建筑面积（kWh/m²·d），按 0.9 为满标度归一
    const floorArea = b.w * 50 * (b.d * 50) * b.floors
    b.intensity = b.energy / Math.max(floorArea, 1)
    aEnergy[i] = Math.min(1, b.intensity / 0.9)
  })

  geo.setAttribute('aHeight', new THREE.InstancedBufferAttribute(aHeight, 1))
  geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(aTint, 3))
  geo.setAttribute('aDelay', new THREE.InstancedBufferAttribute(aDelay, 1))
  geo.setAttribute('aId', new THREE.InstancedBufferAttribute(aId, 1))
  geo.setAttribute('aEnergy', new THREE.InstancedBufferAttribute(aEnergy, 1))

  mesh.instanceMatrix.needsUpdate = true
  mesh.userData.districtId = d.id
  // 悬停检测每次都要扫全部楼栋；预计算包围球后约快 15 倍（结果与原生一致，见 tests/）
  accelerateInstancedRaycast(mesh)
  root.add(mesh)
  meshes.push({ id: d.id, mesh, mat, items })
}

/* ---------- 拾取：命中 instanceId → 楼栋 ---------- */
for (const entry of meshes) {
  registerPickable(entry.mesh, (hit) => {
    if (hit.instanceId == null) return null
    const b = entry.items[hit.instanceId]
    if (!b) return null
    const d = DISTRICT_MAP[entry.id]
    return {
      kind: 'building',
      id: `${entry.id}-${hit.instanceId}`,
      instanceId: hit.instanceId,
      district: entry.id,
      name: `${d.short}·${b.use} #${String(hit.instanceId).padStart(4, '0')}`,
      sub: `${b.floors} 层 · ${Math.round(b.h * 50)}m · 入住率 ${b.occupancy}%`,
      pos: [b.x, b.z],
      height: b.h * VE, // 用于相机聚焦，取渲染高度
      tag: b.use,
      desc: `位于${d.name}，建筑高度 ${Math.round(b.h * 50)} 米，共 ${b.floors} 层，主要用途为${b.use}。楼宇已接入城市能耗与消防物联感知网络。`,
      metrics: [
        { label: '建筑高度', value: `${Math.round(b.h * 50)} m` },
        { label: '地上层数', value: `${b.floors} 层` },
        { label: '日均能耗', value: `${b.energy} kWh` },
        { label: '能耗强度', value: `${(b.intensity ?? 0).toFixed(3)} kWh/㎡` },
      ],
    }
  })
}

/* ---------- 生长入场 ---------- */
let grow = 0
onMounted(() => {
  grow = 0
})

/* ---------- 片区聚焦压暗 + 地下透视压暗 ---------- */
watch(
  [() => state.activeDistrict, () => state.layers.underground],
  ([active, underground]) => {
    for (const { id, mat } of meshes) {
      const focus = !active || active === id ? 1 : 0.18
      // 看地下管线时把地上建筑整体压暗，让视线穿到地面以下
      mat.uniforms.uDim.value = underground ? focus * 0.3 : focus
    }
  },
  { immediate: true },
)

/* ---------- 能耗强度着色模式 ---------- */
watch(
  () => state.layers.energyHeat,
  (on) => {
    for (const { mat } of meshes) mat.uniforms.uMode.value = on ? 1 : 0
  },
  { immediate: true },
)

/* ---------- 选中高亮 ---------- */
watch(
  () => state.selected,
  (sel) => {
    for (const { id, mat } of meshes) {
      mat.uniforms.uSelected.value =
        sel?.kind === 'building' && sel.district === id ? sel.instanceId : -1
    }
  },
)

/* ---------- 悬停高亮（复用 uSelected 之外的通道太重，这里直接改选中值） ---------- */
watch(
  () => state.hovered,
  (h) => {
    if (state.selected?.kind === 'building') return
    for (const { id, mat } of meshes) {
      mat.uniforms.uSelected.value = h?.kind === 'building' && h.district === id ? h.instanceId : -1
    }
  },
)

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed, delta }) => {
  if (!active.value) return
  bus.tick(elapsed)

  if (grow < 1) {
    grow = Math.min(1, grow + delta * 0.42)
    for (const { mat } of meshes) mat.uniforms.uGrow.value = grow
  }

  // 上升扫描带：0 → 8 单位（400m）循环
  const scan = (elapsed * 1.6) % 12
  for (const { mat } of meshes) mat.uniforms.uScan.value = scan
})

onBeforeUnmount(() => {
  bus.dispose()
  boxGeo.dispose()
  for (const { mesh } of meshes) {
    mesh.geometry.dispose()
    mesh.dispose()
  }
})

defineExpose({ totalCount })
</script>

<template>
  <primitive :object="root" />
</template>
