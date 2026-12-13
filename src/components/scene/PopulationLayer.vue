<script setup>
/**
 * 人口密度分布图层
 *
 * 250m × 250m 网格的常住人口密度热力体：
 * 柱体高度与颜色同时编码密度，比纯平面热力图更容易在三维斜视下读数。
 * 配色走「蓝 → 青 → 黄 → 橙 → 红」的连续色带。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { generatePopulationGrid } from '@/data/city.js'
import { registerPickable } from '@/composables/usePicking.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const root = new THREE.Group()
const { cells, max, cellSize } = generatePopulationGrid()

/* 连续色带：低密度冷色、高密度暖色 */
const STOPS = [
  { t: 0.0, c: new THREE.Color('#0b3d6b') },
  { t: 0.3, c: new THREE.Color('#00b4d8') },
  { t: 0.55, c: new THREE.Color('#7dffb0') },
  { t: 0.75, c: new THREE.Color('#ffd35c') },
  { t: 0.9, c: new THREE.Color('#ff8a4c') },
  { t: 1.0, c: new THREE.Color('#ff3b6b') },
]

const tmp = new THREE.Color()
function ramp(t) {
  for (let i = 1; i < STOPS.length; i++) {
    if (t <= STOPS[i].t) {
      const a = STOPS[i - 1]
      const b = STOPS[i]
      const k = (t - a.t) / (b.t - a.t || 1)
      return tmp.copy(a.c).lerp(b.c, k)
    }
  }
  return tmp.copy(STOPS[STOPS.length - 1].c)
}

/* 半透明立方柱，顶面加一层亮色盖 */
const geo = new THREE.BoxGeometry(1, 1, 1)
const mat = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0.5,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
})
const mesh = new THREE.InstancedMesh(geo, mat, cells.length)
mesh.frustumCulled = false
mesh.renderOrder = 22

const dummy = new THREE.Object3D()
const HEIGHT = 26 // 最高密度对应的柱高（场景单位）

cells.forEach((c, i) => {
  const t = c.density / max
  const h = 0.4 + t * t * HEIGHT // 平方增强对比，避免中低密度糊成一片
  dummy.position.set(c.x, h / 2, c.z)
  dummy.scale.set(cellSize * 0.86, h, cellSize * 0.86)
  dummy.rotation.set(0, 0, 0)
  dummy.updateMatrix()
  mesh.setMatrixAt(i, dummy.matrix)
  mesh.setColorAt(i, ramp(t))
  c.h = h
})
mesh.instanceMatrix.needsUpdate = true
mesh.instanceColor.needsUpdate = true
root.add(mesh)

/* 顶面亮盖，强化"柱顶"的读数感 */
const capGeo = new THREE.PlaneGeometry(1, 1)
capGeo.rotateX(-Math.PI / 2)
const capMat = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0.9,
  depthWrite: false,
  side: THREE.DoubleSide,
})
const caps = new THREE.InstancedMesh(capGeo, capMat, cells.length)
caps.frustumCulled = false
caps.renderOrder = 23
cells.forEach((c, i) => {
  const t = c.density / max
  dummy.position.set(c.x, c.h + 0.06, c.z)
  dummy.scale.set(cellSize * 0.86, 1, cellSize * 0.86)
  dummy.updateMatrix()
  caps.setMatrixAt(i, dummy.matrix)
  caps.setColorAt(i, ramp(t).clone().multiplyScalar(1.5))
})
caps.instanceMatrix.needsUpdate = true
caps.instanceColor.needsUpdate = true
root.add(caps)

registerPickable(mesh, (hit) => {
  const c = cells[hit.instanceId]
  if (!c) return null
  return {
    kind: 'popcell',
    id: `pop-${hit.instanceId}`,
    name: `人口网格 ${c.x.toFixed(0)},${c.z.toFixed(0)}`,
    sub: `${c.density.toLocaleString('en-US')} 人/km² · 250m 网格`,
    pos: [c.x, c.z],
    height: c.h / 3.4,
    tag: '人口密度',
    desc: `该 250m×250m 网格常住人口密度约 ${c.density.toLocaleString('en-US')} 人/平方公里，网格内估算常住人口 ${Math.round(c.density * 0.0625).toLocaleString('en-US')} 人。`,
    metrics: [
      { label: '人口密度', value: `${(c.density / 1000).toFixed(1)}k/km²` },
      { label: '网格人口', value: `${Math.round(c.density * 0.0625).toLocaleString('en-US')} 人` },
      { label: '网格边长', value: '250 m' },
      { label: '密度分位', value: `${Math.round((c.density / max) * 100)}%` },
    ],
  }
})

/* 呼吸式起伏，让热力体有"活着"的感觉 */
const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed }) => {
  if (!active.value) return
  const pulse = 0.97 + Math.sin(elapsed * 0.9) * 0.03
  mesh.scale.y = pulse
  caps.scale.y = pulse
})

onBeforeUnmount(() => {
  geo.dispose()
  capGeo.dispose()
  mat.dispose()
  capMat.dispose()
  mesh.dispose()
  caps.dispose()
})

defineExpose({ cellCount: cells.length, maxDensity: max })
</script>

<template>
  <primitive :object="root" />
</template>
