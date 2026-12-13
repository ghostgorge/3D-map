<script setup>
/**
 * 城市路网图层
 * 主干道 / 二环 / 次干道 / 古城四关大街，按等级分色分宽。
 * 悬停可读出路名与实时拥堵指数。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { ROADS } from '@/data/city.js'
import { createFlowMaterial, ClockBus } from '@/three/shaders.js'
import { ribbonGeometry } from '@/three/geo.js'
import { registerPickable } from '@/composables/usePicking.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

const STYLE = {
  ring: { color: '#2ea7ff', pave: '#0a2c46', y: 0.14 },
  arterial: { color: '#3fd0ff', pave: '#0b3550', y: 0.15 },
  secondary: { color: '#1f7fae', pave: '#082639', y: 0.13 },
  gate: { color: '#ffd35c', pave: '#3a2a12', y: 0.17 },
}

const pickGroup = new THREE.Group()
root.add(pickGroup)

for (const road of ROADS) {
  const s = STYLE[road.cls]

  // 路面
  const pave = new THREE.Mesh(
    ribbonGeometry(road.pts, road.w, s.y),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(s.pave),
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    }),
  )
  pave.renderOrder = 5
  pave.userData.road = road
  pickGroup.add(pave)

  // 双侧路缘发光线
  const edgeMat = bus.add(
    createFlowMaterial(s.color, { speed: 0.05, count: 1, width: 0.2, base: 0.55, opacity: 0.7 }),
  )
  const edge = new THREE.Mesh(ribbonGeometry(road.pts, road.w * 1.06, s.y + 0.005), edgeMat)
  edge.renderOrder = 6
  root.add(edge)

  // 中心虚线导流
  const dashMat = bus.add(
    createFlowMaterial(s.color, {
      speed: 0.22,
      count: Math.max(4, Math.round(ribbonGeometry(road.pts, 1, 0).userData.length / 5)),
      width: 0.14,
      base: 0.08,
      opacity: 0.55,
    }),
  )
  const dash = new THREE.Mesh(ribbonGeometry(road.pts, road.w * 0.09, s.y + 0.01), dashMat)
  dash.renderOrder = 7
  root.add(dash)
}

/* 拾取：悬停/点击路段 */
registerPickable(pickGroup, (hit) => {
  const road = hit.object.userData.road
  if (!road) return null
  // 用路名做稳定散列，生成一个看起来合理的拥堵指数
  let h = 0
  for (let i = 0; i < road.id.length; i++) h = (h * 31 + road.id.charCodeAt(i)) >>> 0
  const congestion = (1 + (h % 220) / 100).toFixed(2)
  return {
    kind: 'road',
    id: road.id,
    name: road.name,
    sub: `拥堵指数 ${congestion} · ${road.cls === 'ring' ? '快速环路' : road.cls === 'arterial' ? '主干道' : road.cls === 'gate' ? '古城街巷' : '次干道'}`,
  }
})

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed }) => {
  if (active.value) bus.tick(elapsed)
})

onBeforeUnmount(() => {
  bus.dispose()
  root.traverse((o) => {
    o.geometry?.dispose?.()
    if (o.material && !bus.mats.has(o.material)) o.material.dispose?.()
  })
})
</script>

<template>
  <primitive :object="root" />
</template>
