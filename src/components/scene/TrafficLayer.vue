<script setup>
/**
 * 交通流量图层
 * 1200 个车流光点沿真实路网双向行驶，
 * 车速与颜色按路段拥堵指数变化（畅通=青，缓行=黄，拥堵=红）。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { ROADS, mulberry32 } from '@/data/city.js'
import { createPolylineSampler } from '@/three/geo.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const COUNT = 1200
const root = new THREE.Group()

const rand = mulberry32(77321)

// 只在主干道 / 二环 / 次干道上跑车
const lanes = ROADS.filter((r) => r.cls !== 'gate')
const samplers = lanes.map((r) => createPolylineSampler(r.pts))
const laneLen = samplers.map((s) => s.length)
const totalLen = laneLen.reduce((a, b) => a + b, 0)

/* 车流光点：细长方块，AdditiveBlending 制造拖尾感 */
const geo = new THREE.BoxGeometry(0.16, 0.06, 0.5)
const mat = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0.95,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
})
const mesh = new THREE.InstancedMesh(geo, mat, COUNT)
mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
mesh.frustumCulled = false
mesh.renderOrder = 9
root.add(mesh)

// 每条车道的拥堵系数（0 畅通 → 1 拥堵），决定车速与配色
const congestion = lanes.map((r) => {
  let h = 0
  for (let i = 0; i < r.id.length; i++) h = (h * 31 + r.id.charCodeAt(i)) >>> 0
  return (h % 100) / 100
})

const cars = []
const colorFree = new THREE.Color('#3fffd0')
const colorSlow = new THREE.Color('#ffd35c')
const colorJam = new THREE.Color('#ff5c7a')
const tmpColor = new THREE.Color()

for (let i = 0; i < COUNT; i++) {
  // 按长度加权挑车道，长路上车更多
  let pick = rand() * totalLen
  let li = 0
  while (li < lanes.length - 1 && pick > laneLen[li]) {
    pick -= laneLen[li]
    li++
  }
  const c = congestion[li]
  const dir = rand() > 0.5 ? 1 : -1
  cars.push({
    lane: li,
    t: rand(),
    dir,
    // 拥堵越高越慢；再叠加个体差异
    speed: ((0.9 - c * 0.62) * (0.7 + rand() * 0.6) * 6) / Math.max(laneLen[li], 1),
    offset: dir > 0 ? lanes[li].w * 0.24 : -lanes[li].w * 0.24,
  })

  tmpColor.copy(c < 0.4 ? colorFree : c < 0.72 ? colorSlow : colorJam)
  tmpColor.multiplyScalar(0.7 + rand() * 0.5)
  mesh.setColorAt(i, tmpColor)
}
mesh.instanceColor.needsUpdate = true

/*
 * 直接写实例矩阵：车辆只绕 Y 轴旋转、无缩放，
 * 省掉 Object3D.updateMatrix() 里的 Euler → Quaternion → compose 开销。
 * 列主序：[ c 0 -s 0 | 0 1 0 0 | s 0 c 0 | x y z 1 ]
 */
const matArr = mesh.instanceMatrix.array
const p = { x: 0, z: 0, dirX: 1, dirZ: 0 }

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ delta }) => {
  if (!active.value) return
  const dt = Math.min(delta, 0.05)
  for (let i = 0; i < COUNT; i++) {
    const car = cars[i]
    car.t += car.speed * car.dir * dt
    if (car.t > 1) car.t -= 1
    if (car.t < 0) car.t += 1

    samplers[car.lane].sample(car.t, p)
    // 车道横向偏移（右侧行驶）
    const nx = -p.dirZ * car.offset
    const nz = p.dirX * car.offset

    // 朝向 = atan2(dirX·dir, dirZ·dir)，sin/cos 直接取单位方向向量
    const s = p.dirX * car.dir
    let c = p.dirZ * car.dir
    if (s === 0 && c === 0) c = 1 // 零长度段兜底，避免退化成 0 缩放矩阵
    const o = i * 16
    matArr[o] = c
    matArr[o + 1] = 0
    matArr[o + 2] = -s
    matArr[o + 3] = 0
    matArr[o + 4] = 0
    matArr[o + 5] = 1
    matArr[o + 6] = 0
    matArr[o + 7] = 0
    matArr[o + 8] = s
    matArr[o + 9] = 0
    matArr[o + 10] = c
    matArr[o + 11] = 0
    matArr[o + 12] = p.x + nx
    matArr[o + 13] = 0.2
    matArr[o + 14] = p.z + nz
    matArr[o + 15] = 1
  }
  mesh.instanceMatrix.needsUpdate = true
})

onBeforeUnmount(() => {
  geo.dispose()
  mat.dispose()
  mesh.dispose()
})
</script>

<template>
  <primitive :object="root" />
</template>
