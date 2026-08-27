<script setup>
/**
 * 地形底座图层
 *  · 发光网格地面（含中心雷达脉冲）
 *  · 七大片区边界光墙 + 底面色块（层级 1 的可点击热区）
 *  · 外围行政边界环
 */
import { computed, onBeforeUnmount, watchEffect } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { CITY, DISTRICTS } from '@/data/city.js'
import { createGroundMaterial, createWallMaterial, ClockBus } from '@/three/shaders.js'
import { wallGeometry } from '@/three/geo.js'
import { useCityStore } from '@/composables/useCityStore.js'
import { registerPickable } from '@/composables/usePicking.js'

const { state, enterDistrict } = useCityStore()
const bus = new ClockBus()
const root = new THREE.Group()

/* ---------- 网格地面 ---------- */
const groundMat = bus.add(createGroundMaterial())
groundMat.uniforms.uExtent.value = CITY.extent * 2.1
const ground = new THREE.Mesh(new THREE.PlaneGeometry(CITY.extent * 4.2, CITY.extent * 4.2, 1, 1), groundMat)
ground.rotation.x = -Math.PI / 2
ground.position.y = -0.02
ground.renderOrder = -10
root.add(ground)

/* ---------- 片区 ---------- */
const plates = new THREE.Group()
const wallMeshes = []
const plateMeshes = []
root.add(plates)

/**
 * 片区之间存在真实的包含关系（古城岛整个嵌在湖滨带里），
 * DISTRICTS 的数组序就是归属优先级。这里按同一顺序把底面逐层抬高
 * 千分之几个单位，保证小片区压在大片区之上 —— 既不会 z-fighting，
 * 射线拾取也总是先命中语义更强的那个。
 */
DISTRICTS.forEach((d, di) => {
  const { minX, maxX, minZ, maxZ } = d.bounds
  const lift = (DISTRICTS.length - di) * 0.004
  const pts = [
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ]

  // 边界光墙
  const wallMat = bus.add(createWallMaterial(d.color, { opacity: 0.34, flow: 0.2 }))
  const wall = new THREE.Mesh(wallGeometry(pts, 2.4, true), wallMat)
  wall.position.y = 0.02 + lift
  wall.renderOrder = 4
  wall.userData.district = d.id
  plates.add(wall)
  wallMeshes.push({ mesh: wall, mat: wallMat, id: d.id })

  // 底面色块（拾取热区）
  const plateMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(d.color),
    transparent: true,
    opacity: 0.055,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(maxX - minX, maxZ - minZ), plateMat)
  plate.rotation.x = -Math.PI / 2
  plate.position.set((minX + maxX) / 2, 0.01 + lift, (minZ + maxZ) / 2)
  plate.renderOrder = -5
  plate.userData.district = d.id
  plates.add(plate)
  plateMeshes.push({ mesh: plate, mat: plateMat, id: d.id })

  // 四角直角标记
  const corner = new THREE.LineSegments(
    cornerMarks(minX, minZ, maxX, maxZ, 3.2),
    new THREE.LineBasicMaterial({ color: new THREE.Color(d.color), transparent: true, opacity: 0.75 }),
  )
  corner.position.y = 0.06 + lift
  plates.add(corner)
})

function cornerMarks(minX, minZ, maxX, maxZ, len) {
  const v = []
  const push = (x1, z1, x2, z2) => v.push(x1, 0, z1, x2, 0, z2)
  push(minX, minZ, minX + len, minZ)
  push(minX, minZ, minX, minZ + len)
  push(maxX, minZ, maxX - len, minZ)
  push(maxX, minZ, maxX, minZ + len)
  push(minX, maxZ, minX + len, maxZ)
  push(minX, maxZ, minX, maxZ - len)
  push(maxX, maxZ, maxX - len, maxZ)
  push(maxX, maxZ, maxX, maxZ - len)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3))
  return g
}

/* ---------- 行政边界环 ---------- */
const borderMat = bus.add(createWallMaterial('#00e5ff', { opacity: 0.22, flow: 0.12 }))
const E = CITY.extent
const border = new THREE.Mesh(
  wallGeometry(
    [
      [-E, -E],
      [E, -E],
      [E, E],
      [-E, E],
    ],
    5,
    true,
  ),
  borderMat,
)
root.add(border)

/* ---------- 拾取：点击片区底面进入 L2 ---------- */
registerPickable(plates, (hit) => {
  const id = hit.object.userData.district
  if (!id) return null
  const d = DISTRICTS.find((x) => x.id === id)
  return { kind: 'district', id, name: d.name, sub: `${d.area} · ${d.population}人`, district: id }
})

/* ---------- 地下透视：开启地下管线时地面转半透明 ---------- */
watchEffect(() => {
  const underground = !!state.layers.underground
  groundMat.uniforms.uAlpha.value = underground ? 0.16 : 1
  // 地面网格本身也压暗，避免盖住管线
  groundMat.uniforms.uGrid.value.setHex(underground ? 0x03202f : 0x08405f)
})

/* ---------- 高亮当前片区 ---------- */
watchEffect(() => {
  const active = state.activeDistrict
  const hoverId = state.hovered?.kind === 'district' ? state.hovered.id : null
  for (const { mat, id } of wallMeshes) {
    const on = active === id
    mat.uniforms.uOpacity.value = on ? 0.85 : hoverId === id ? 0.6 : active ? 0.1 : 0.34
  }
  for (const { mat, id } of plateMeshes) {
    const on = active === id
    mat.opacity = on ? 0.14 : hoverId === id ? 0.11 : active ? 0.02 : 0.055
  }
})

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => bus.tick(elapsed))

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
