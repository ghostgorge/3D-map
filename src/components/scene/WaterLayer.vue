<script setup>
/**
 * 水系图层
 *  · 东昌湖（GIS 实测岸线，挖出古城岛与湖心小岛）
 *  · 京杭大运河（古运河）· 徒骇河
 *  · 湖岸发光轮廓与水面雾气
 *
 * 岸线与河道走向全部来自 src/data/geometry.js 的实测几何，
 * 不再是对称的圆角矩形近似 —— 真实的东昌湖向西、向南展开，
 * 古城岛偏在湖的东北角。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { ANCIENT_RING, CANAL, LAKE_ISLETS, LAKE_RING, TUHAI } from '@/data/city.js'
import { createFlowMaterial, createWaterMaterial, ClockBus } from '@/three/shaders.js'
import { polygonGeometry, resample, ribbonGeometry, wallGeometry } from '@/three/geo.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

/* ---------- 东昌湖 ---------- */
const lakeMat = bus.add(
  createWaterMaterial({
    deep: '#04223d',
    shallow: '#0e78a8',
    glow: '#5fe0ff',
    opacity: 0.92,
    scale: 0.9,
  }),
)
const lake = new THREE.Mesh(polygonGeometry(LAKE_RING, [ANCIENT_RING, ...LAKE_ISLETS]), lakeMat)
lake.position.y = 0.05
lake.renderOrder = 1
root.add(lake)

/* 湖岸轮廓光带 —— 沿真实岸线走一圈 */
const shoreMat = bus.add(
  createFlowMaterial('#4fe0ff', { speed: 0.12, count: 1, width: 0.12, base: 0.5, opacity: 0.85 }),
)
const shore = new THREE.Mesh(ribbonGeometry([...LAKE_RING, LAKE_RING[0]], 0.7, 0.09), shoreMat)
shore.renderOrder = 3
root.add(shore)

/* 湖岸低矮雾墙 */
const mistMat = bus.add(
  createFlowMaterial('#2ea7ff', { speed: 0.06, count: 1, width: 0.5, base: 0.22, opacity: 0.35 }),
)
const mist = new THREE.Mesh(wallGeometry([...LAKE_RING, LAKE_RING[0]], 1.6), mistMat)
mist.position.y = 0.06
mist.renderOrder = 3
root.add(mist)

/* ---------- 古城护城河内圈光带 ---------- */
const moatMat = bus.add(
  createFlowMaterial('#ffd35c', { speed: 0.1, count: 1, width: 0.1, base: 0.42, opacity: 0.9 }),
)
const moat = new THREE.Mesh(ribbonGeometry([...ANCIENT_RING, ANCIENT_RING[0]], 0.55, 0.12), moatMat)
moat.renderOrder = 3
root.add(moat)

/* ---------- 湖心小岛轮廓 ---------- */
const isletMat = bus.add(
  createFlowMaterial('#7dffb0', { speed: 0.08, count: 1, width: 0.14, base: 0.4, opacity: 0.6 }),
)
for (const islet of LAKE_ISLETS) {
  const line = new THREE.Mesh(ribbonGeometry([...islet, islet[0]], 0.4, 0.11), isletMat)
  line.renderOrder = 3
  root.add(line)
}

/* ---------- 河道 ---------- */
function river(pts, width, colors) {
  const smooth = resample(pts, 3)
  const mat = bus.add(
    createWaterMaterial({
      deep: colors.deep,
      shallow: colors.shallow,
      glow: colors.glow,
      opacity: 0.82,
      scale: 2.4,
    }),
  )
  const mesh = new THREE.Mesh(ribbonGeometry(smooth, width, 0.06), mat)
  mesh.renderOrder = 2
  root.add(mesh)

  // 河道中心流光（体现流向）
  const flowMat = bus.add(
    createFlowMaterial(colors.glow, {
      speed: 0.16,
      count: 5,
      width: 0.05,
      base: 0.1,
      opacity: 0.8,
    }),
  )
  const flow = new THREE.Mesh(ribbonGeometry(smooth, width * 0.35, 0.11), flowMat)
  flow.renderOrder = 4
  root.add(flow)
  return mesh
}

// 京杭大运河（古运河）：暖金蓝调，强调"漕运文化带"，自北向南穿城东
river(CANAL, 2.2, { deep: '#04202e', shallow: '#0d7a9c', glow: '#5fe8ff' })
// 徒骇河：自西南向东北掠过城区东南侧，是区内最大的自然河流
river(TUHAI, 3.4, { deep: '#031a2a', shallow: '#0a5f8c', glow: '#3fd0ff' })

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed }) => {
  if (active.value) bus.tick(elapsed)
})

onBeforeUnmount(() => {
  bus.dispose()
  root.traverse((o) => o.geometry?.dispose?.())
})
</script>

<template>
  <primitive :object="root" />
</template>
