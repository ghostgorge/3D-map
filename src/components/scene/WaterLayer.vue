<script setup>
/**
 * 水系图层（数据来自城市包 geometry.json 的 water，见 docs/CITY-PACKAGE.md）
 *  · 水面 areas：挖掉其中的岛屿，带岸线光带与低矮雾墙
 *  · 岛屿 islands：outline=moat 画金色护城河内圈（如东昌府古城），islet 画淡绿轮廓
 *  · 河道 rivers：按各自宽度与配色画水带 + 中心流光（体现流向）
 * 渲染顺序与抽包前一致，东昌府区画面不变。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { WATER } from '@/data/city.js'
import { createFlowMaterial, createWaterMaterial, ClockBus } from '@/three/shaders.js'
import { polygonGeometry, resample, ribbonGeometry, wallGeometry } from '@/three/geo.js'

const bus = new ClockBus()
const root = new THREE.Group()
const islandById = Object.fromEntries(WATER.islands.map((i) => [i.id, i]))
const closed = (ring) => [...ring, ring[0]]

/* ---------- 水面 ---------- */
for (const area of WATER.areas) {
  const holes = (area.islands ?? []).map((id) => islandById[id]?.ring).filter(Boolean)
  const lakeMat = bus.add(
    createWaterMaterial({ deep: '#04223d', shallow: '#0e78a8', glow: '#5fe0ff', opacity: 0.92, scale: 0.9 }),
  )
  const lake = new THREE.Mesh(polygonGeometry(area.ring, holes), lakeMat)
  lake.position.y = 0.05
  lake.renderOrder = 1
  root.add(lake)

  /* 湖岸轮廓光带 —— 沿真实岸线走一圈 */
  const shoreMat = bus.add(
    createFlowMaterial('#4fe0ff', { speed: 0.12, count: 1, width: 0.12, base: 0.5, opacity: 0.85 }),
  )
  const shore = new THREE.Mesh(ribbonGeometry(closed(area.ring), 0.7, 0.09), shoreMat)
  shore.renderOrder = 3
  root.add(shore)

  /* 湖岸低矮雾墙 */
  const mistMat = bus.add(
    createFlowMaterial('#2ea7ff', { speed: 0.06, count: 1, width: 0.5, base: 0.22, opacity: 0.35 }),
  )
  const mist = new THREE.Mesh(wallGeometry(closed(area.ring), 1.6), mistMat)
  mist.position.y = 0.06
  mist.renderOrder = 3
  root.add(mist)
}

/* ---------- 护城河内圈光带 ---------- */
for (const isl of WATER.islands.filter((i) => i.outline === 'moat')) {
  const moatMat = bus.add(
    createFlowMaterial('#ffd35c', { speed: 0.1, count: 1, width: 0.1, base: 0.42, opacity: 0.9 }),
  )
  const moat = new THREE.Mesh(ribbonGeometry(closed(isl.ring), 0.55, 0.12), moatMat)
  moat.renderOrder = 3
  root.add(moat)
}

/* ---------- 小岛轮廓 ---------- */
const islets = WATER.islands.filter((i) => i.outline !== 'moat')
if (islets.length) {
  const isletMat = bus.add(
    createFlowMaterial('#7dffb0', { speed: 0.08, count: 1, width: 0.14, base: 0.4, opacity: 0.6 }),
  )
  for (const islet of islets) {
    const line = new THREE.Mesh(ribbonGeometry(closed(islet.ring), 0.4, 0.11), isletMat)
    line.renderOrder = 3
    root.add(line)
  }
}

/* ---------- 河道 ---------- */
const DEFAULT_PALETTE = { deep: '#031a2a', shallow: '#0a5f8c', glow: '#3fd0ff' }
function river(pts, width, colors) {
  const smooth = resample(pts, 3)
  const mat = bus.add(
    createWaterMaterial({ deep: colors.deep, shallow: colors.shallow, glow: colors.glow, opacity: 0.82, scale: 2.4 }),
  )
  const mesh = new THREE.Mesh(ribbonGeometry(smooth, width, 0.06), mat)
  mesh.renderOrder = 2
  root.add(mesh)

  // 河道中心流光（体现流向）
  const flowMat = bus.add(
    createFlowMaterial(colors.glow, { speed: 0.16, count: 5, width: 0.05, base: 0.1, opacity: 0.8 }),
  )
  const flow = new THREE.Mesh(ribbonGeometry(smooth, width * 0.35, 0.11), flowMat)
  flow.renderOrder = 4
  root.add(flow)
  return mesh
}

for (const r of WATER.rivers) if (r.pts.length > 1) river(r.pts, r.width, { ...DEFAULT_PALETTE, ...r.palette })

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => bus.tick(elapsed))

onBeforeUnmount(() => {
  bus.dispose()
  root.traverse((o) => o.geometry?.dispose?.())
})
</script>

<template>
  <primitive :object="root" />
</template>
