<script setup>
/**
 * 公共安防图层
 * 沿主干道布设的视频监控杆（含覆盖视锥）+ 古城雷达扫描 + 离线点位告警。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { generateCameras } from '@/data/city.js'
import { createPulseRingMaterial, createRadarMaterial, ClockBus } from '@/three/shaders.js'
import { registerPickable } from '@/composables/usePicking.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

const cams = generateCameras()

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
  dummy.position.set(c.x, 0.55, c.z)
  dummy.rotation.set(0, 0, 0)
  dummy.scale.setScalar(1)
  dummy.updateMatrix()
  poles.setMatrixAt(i, dummy.matrix)

  dummy.position.set(c.x, 1.12, c.z)
  dummy.updateMatrix()
  heads.setMatrixAt(i, dummy.matrix)
  heads.setColorAt(i, col.set(c.online ? '#39f0c3' : '#ff5c7a'))

  // 视锥：从杆顶朝 yaw 方向斜向下
  dummy.position.set(c.x + Math.cos(c.yaw) * 1.2, 0.72, c.z + Math.sin(c.yaw) * 1.2)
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
  const c = cams[hit.instanceId]
  if (!c) return null
  return {
    kind: 'camera',
    id: `cam-${hit.instanceId}`,
    name: `监控点位 LC-${String(hit.instanceId).padStart(4, '0')}`,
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
const offline = cams.filter((c) => !c.online).slice(0, 14)
const alarmMat = bus.add(
  createPulseRingMaterial('#ff5c7a', { speed: 0.85, count: 2, opacity: 0.9 }),
)
for (const c of offline) {
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), alarmMat)
  ring.rotation.x = -Math.PI / 2
  ring.position.set(c.x, 0.22, c.z)
  ring.renderOrder = 17
  root.add(ring)
}

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed }) => {
  if (active.value) bus.tick(elapsed)
})

onBeforeUnmount(() => {
  bus.dispose()
  poleGeo.dispose()
  headGeo.dispose()
  coneGeo.dispose()
  poleMat.dispose()
  headOnline.dispose()
  headOffline.dispose()
  coneMat.dispose()
  poles.dispose()
  heads.dispose()
  cones.dispose()
  // 雷达平面与每个告警圈各自 new 了 PlaneGeometry，必须逐个释放 ——
  // 原先漏掉了，每开关一次图层泄漏 14 个几何体
  root.traverse((o) => {
    if (!o.isInstancedMesh) o.geometry?.dispose?.()
  })
})

defineExpose({ total: cams.length, offline: offline.length })
</script>

<template>
  <primitive :object="root" />
</template>
