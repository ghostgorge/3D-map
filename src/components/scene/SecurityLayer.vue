<script setup>
/**
 * 公共安防图层
 * 沿主干道布设的视频监控杆（含覆盖视锥）+ 古城雷达扫描 + 离线点位告警。
 * 点位来自 useDataStore 的 cameras 集合；在线状态变化时原地改色、移动告警环。
 */
import { onBeforeUnmount, watch } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { useDataStore } from '@/composables/useDataStore.js'
import { createPulseRingMaterial, createRadarMaterial, ClockBus } from '@/three/shaders.js'
import { buildCameraPole } from '@/three/geo.js'
import { registerPickable } from '@/composables/usePicking.js'

const { revs, get, list } = useDataStore()
const bus = new ClockBus()
const root = new THREE.Group()

const cams = list('cameras')
const indexById = new Map(cams.map((c, i) => [c.id, i]))

/* ---------- 监控杆（用 InstancedMesh 画杆，视锥单独批量画） ---------- */
const poleGeo = new THREE.CylinderGeometry(0.035, 0.05, 1.1, 5)
const poleMat = new THREE.MeshStandardMaterial({
  color: '#0f3346',
  emissive: '#39f0c3',
  emissiveIntensity: 0.6,
  roughness: 0.5,
})
const poles = new THREE.InstancedMesh(poleGeo, poleMat, cams.length)
poles.frustumCulled = false

const headGeo = new THREE.SphereGeometry(0.085, 8, 6)
const headOnline = new THREE.MeshBasicMaterial({ color: '#39f0c3' })
const headOffline = new THREE.MeshBasicMaterial({ color: '#ff5c7a' })
const heads = new THREE.InstancedMesh(headGeo, headOnline, cams.length)
heads.frustumCulled = false
heads.instanceColor = null

/* ---------- 视锥 ---------- */
const coneGeo = new THREE.ConeGeometry(0.9, 3.0, 12, 1, true)
const coneMat = new THREE.MeshBasicMaterial({
  color: '#39f0c3',
  transparent: true,
  opacity: 0.07,
  side: THREE.DoubleSide,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
})
const cones = new THREE.InstancedMesh(coneGeo, coneMat, cams.length)
cones.frustumCulled = false
cones.renderOrder = 16

const dummy = new THREE.Object3D()
const col = new THREE.Color()

cams.forEach((c, i) => {
  const [cx, cz] = c.pos
  dummy.position.set(cx, 0.55, cz)
  dummy.rotation.set(0, 0, 0)
  dummy.scale.setScalar(1)
  dummy.updateMatrix()
  poles.setMatrixAt(i, dummy.matrix)

  dummy.position.set(cx, 1.12, cz)
  dummy.updateMatrix()
  heads.setMatrixAt(i, dummy.matrix)
  heads.setColorAt(i, col.set(c.online ? '#39f0c3' : '#ff5c7a'))

  // 视锥：从杆顶朝 yaw 方向斜向下
  dummy.position.set(cx + Math.cos(c.yaw) * 1.2, 0.72, cz + Math.sin(c.yaw) * 1.2)
  dummy.rotation.set(0, -c.yaw, Math.PI / 2 + 0.45)
  dummy.scale.setScalar(c.type === '球机' ? 1.25 : 1)
  dummy.updateMatrix()
  cones.setMatrixAt(i, dummy.matrix)
})
poles.instanceMatrix.needsUpdate = true
heads.instanceMatrix.needsUpdate = true
heads.instanceColor.needsUpdate = true
cones.instanceMatrix.needsUpdate = true

root.add(poles, heads, cones)

registerPickable(heads, (hit) => {
  const base = cams[hit.instanceId]
  if (!base) return null
  const c = get('cameras', base.id) ?? base
  return {
    kind: 'camera',
    id: c.id,
    name: c.name,
    sub: `${c.road} · ${c.type} · ${c.online ? '在线' : '离线告警'}`,
  }
})

/* ---------- 古城雷达扫描 ---------- */
const radarMat = bus.add(createRadarMaterial('#39f0c3'))
const radar = new THREE.Mesh(new THREE.PlaneGeometry(58, 58), radarMat)
radar.rotation.x = -Math.PI / 2
radar.position.y = 0.3
radar.renderOrder = 8
root.add(radar)

/* ---------- 离线点位告警脉冲 ---------- */
// 固定 14 个环做对象池，离线点位变化时只挪位置、改显隐，不增删网格
const ALARM_SLOTS = 14
const alarmMat = bus.add(createPulseRingMaterial('#ff5c7a', { speed: 0.85, count: 2, opacity: 0.9 }))
const alarmGeo = new THREE.PlaneGeometry(6, 6)
const alarmRings = Array.from({ length: ALARM_SLOTS }, () => {
  const ring = new THREE.Mesh(alarmGeo, alarmMat)
  ring.rotation.x = -Math.PI / 2
  ring.renderOrder = 17
  ring.visible = false
  root.add(ring)
  return ring
})
let offlineCount = 0
function placeAlarms(list) {
  const offline = list.filter((c) => !c.online)
  offlineCount = offline.length
  alarmRings.forEach((ring, k) => {
    const c = offline[k]
    ring.visible = !!c
    if (c) ring.position.set(c.pos[0], 0.22, c.pos[1])
  })
}
placeAlarms(cams)

/** 在线状态变化：改点位颜色、重排告警环 */
watch(
  () => revs.cameras,
  () => {
    const now = list('cameras')
    for (const c of now) {
      const i = indexById.get(c.id)
      if (i !== undefined) heads.setColorAt(i, col.set(c.online ? '#39f0c3' : '#ff5c7a'))
    }
    heads.instanceColor.needsUpdate = true
    placeAlarms(now)
  },
)

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => bus.tick(elapsed))

onBeforeUnmount(() => {
  bus.dispose()
  poleGeo.dispose()
  headGeo.dispose()
  coneGeo.dispose()
  alarmGeo.dispose()
  poleMat.dispose()
  headOnline.dispose()
  headOffline.dispose()
  coneMat.dispose()
  poles.dispose()
  heads.dispose()
  cones.dispose()
})

defineExpose({ total: cams.length, offline: () => offlineCount })
</script>

<template>
  <primitive :object="root" />
</template>
