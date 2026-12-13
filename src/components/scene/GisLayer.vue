<script setup>
/**
 * 高德 GIS 行政区划图层
 *
 * 三层信息，来源与可信度分得很清楚：
 *   1. 区界光墙   —— 高德官方多边形，真实数据
 *   2. 街道中心点 —— 高德官方坐标，真实数据
 *   3. 街道分区面 —— 泰森多边形**近似**（高德不提供街道边界），
 *                    界面上标注 approx，不与前两者混为一谈
 *
 * 东昌府区实际辖域约 40km 跨度，而三维城市模型只覆盖中心建成区
 * （约 10km×10km）。两者叠在一起，正好一眼看出"模型坐落在真实区界之内"。
 */
import { onBeforeUnmount, watch, watchEffect } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { createFlowMaterial, createWallMaterial, ClockBus } from '@/three/shaders.js'
import { ribbonGeometry, wallGeometry } from '@/three/geo.js'
import { useGisCity } from '@/gis/useGisCity.js'
import { useCityStore } from '@/composables/useCityStore.js'
import { registerPickable } from '@/composables/usePicking.js'
import { clearLabels, registerLabel } from '@/composables/useLabels.js'

const { gis } = useGisCity()
const { state } = useCityStore()

const bus = new ClockBus()
const root = new THREE.Group()
let built = false

// build() 是在 watch 回调里跑的（等 GIS 数据到达），那时已无活动组件实例，
// registerPickable 注册不了生命周期钩子，所以这里自己收着卸载函数。
const pickOffs = []

const PALETTE = [
  '#00e5ff',
  '#39f0c3',
  '#b48cff',
  '#ffd35c',
  '#ff8a4c',
  '#4ea8ff',
  '#7dffb0',
  '#ff6bd6',
]

function build() {
  if (built || gis.status !== 'ready') return
  built = true

  /* ---------- 1. 区界（官方数据） ---------- */
  for (const ring of gis.boundary) {
    if (ring.length < 3) continue
    const closed = [...ring, ring[0]]

    const wallMat = bus.add(createWallMaterial('#00e5ff', { opacity: 0.42, flow: 0.14 }))
    const wall = new THREE.Mesh(wallGeometry(closed, 12), wallMat)
    wall.position.y = 0.05
    wall.renderOrder = 6
    root.add(wall)

    const edgeMat = bus.add(
      createFlowMaterial('#5fe8ff', { speed: 0.04, count: 1, width: 0.14, base: 0.65, opacity: 1 }),
    )
    const edge = new THREE.Mesh(ribbonGeometry(closed, 2.2, 0.22), edgeMat)
    edge.renderOrder = 7
    root.add(edge)
  }

  /* ---------- 3. 街道分区面（泰森近似） ---------- */
  const part = gis.partition
  if (part?.cells?.length) {
    const geo = new THREE.PlaneGeometry(1, 1)
    geo.rotateX(-Math.PI / 2)
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.InstancedMesh(geo, mat, part.cells.length)
    mesh.frustumCulled = false
    mesh.renderOrder = -3

    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    part.cells.forEach((c, i) => {
      dummy.position.set(c.x, 0.02, c.z)
      dummy.scale.set(part.step, 1, part.step)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      mesh.setColorAt(i, col.set(PALETTE[c.site % PALETTE.length]))
    })
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor.needsUpdate = true
    root.add(mesh)

    pickOffs.push(
      registerPickable(mesh, (hit) => {
        const c = part.cells[hit.instanceId]
        const s = gis.streets[c?.site]
        if (!s) return null
        return streetPayload(s, c.site)
      }),
    )
  }

  /* ---------- 2. 街道中心点（官方数据） ---------- */
  const pinGeo = new THREE.ConeGeometry(0.9, 3.2, 6)
  const pinMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95 })
  const pins = new THREE.InstancedMesh(pinGeo, pinMat, gis.streets.length)
  pins.frustumCulled = false
  pins.renderOrder = 21

  const dummy = new THREE.Object3D()
  const col = new THREE.Color()
  gis.streets.forEach((s, i) => {
    dummy.position.set(s.center[0], 1.8, s.center[1])
    dummy.rotation.set(Math.PI, 0, 0) // 尖端朝下，指向中心点
    dummy.scale.setScalar(s.urban ? 1.15 : 0.85)
    dummy.updateMatrix()
    pins.setMatrixAt(i, dummy.matrix)
    pins.setColorAt(i, col.set(PALETTE[i % PALETTE.length]))

    registerLabel(
      `street:${i}`,
      [s.center[0], 4.4, s.center[1]],
      { ...s, color: PALETTE[i % PALETTE.length], index: i },
      { kind: 'street', maxDist: 900 },
    )
  })
  pins.instanceMatrix.needsUpdate = true
  pins.instanceColor.needsUpdate = true
  root.add(pins)

  pickOffs.push(
    registerPickable(pins, (hit) => {
      const s = gis.streets[hit.instanceId]
      return s ? streetPayload(s, hit.instanceId) : null
    }),
  )
}

function streetPayload(s, i) {
  return {
    kind: 'street',
    id: `street-${i}`,
    name: s.name,
    sub: `${s.level === 'street' ? '街道/镇' : s.level} · 约 ${s.areaKm2Approx.toFixed(1)} km²`,
    pos: s.center,
    height: 2,
    tag: '高德 GIS',
    desc:
      `${s.name}，中心点坐标 ${s.lngLat[0].toFixed(5)}, ${s.lngLat[1].toFixed(5)}（高德官方数据）。` +
      `面积为泰森多边形近似值 —— 高德 DistrictSearch 在街道级不返回边界多边形，` +
      `此处按"区界内每个网格归属最近中心点"推算，仅供空间关系参考，不是官方行政边界。`,
    metrics: [
      { label: '中心经度', value: s.lngLat[0].toFixed(5) },
      { label: '中心纬度', value: s.lngLat[1].toFixed(5) },
      { label: '近似面积', value: `≈${s.areaKm2Approx.toFixed(1)} km²` },
      { label: '建模覆盖', value: s.urban ? '在建成区内' : '仅标注' },
    ],
  }
}

watch(() => gis.status, build, { immediate: true })

watchEffect(() => {
  root.visible = state.layers.gis !== false
})

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => bus.tick(elapsed))

onBeforeUnmount(() => {
  for (const off of pickOffs) off()
  pickOffs.length = 0
  clearLabels('street:')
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
