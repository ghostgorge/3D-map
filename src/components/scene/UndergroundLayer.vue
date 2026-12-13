<script setup>
/**
 * 地下管线图层
 *
 * 六大市政管网（给水/排水/燃气/热力/电力/通信）沿主干道敷设，
 * 各自按规范埋深分层，横断面上错开排布 —— 这正是"管线综合"的核心信息。
 *
 * 开启该图层时会进入「地下透视」模式：地面转半透明、建筑压暗、
 * 相机允许俯角更低，便于看清地下部分（由 CityScene 统一协调）。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { PIPE_TYPES, generateManholes, generatePipes } from '@/data/city.js'
import { createFlowMaterial, ClockBus } from '@/three/shaders.js'
import { registerPickable } from '@/composables/usePicking.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

const pipes = generatePipes()
const manholes = generateManholes()
const typeMap = Object.fromEntries(PIPE_TYPES.map((t) => [t.id, t]))

/* ---------- 管线本体 ---------- */
const pickGroup = new THREE.Group()
root.add(pickGroup)

for (const p of pipes) {
  const t = typeMap[p.type]
  const curve = new THREE.CatmullRomCurve3(
    p.pts.map(([x, z]) => new THREE.Vector3(x, p.y, z)),
    false,
    'catmullrom',
    0,
  )

  // 管身
  const tube = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(8, p.pts.length * 4), p.radius, 8, false),
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(t.color).multiplyScalar(0.28),
      emissive: new THREE.Color(t.color),
      emissiveIntensity: 0.65,
      roughness: 0.45,
      metalness: 0.55,
    }),
  )
  tube.renderOrder = 3
  tube.userData.pipe = { ...p, meta: t }
  pickGroup.add(tube)

  // 管内介质流向（略粗一圈的加色流光，体现输送方向）
  const flowMat = bus.add(
    createFlowMaterial(t.color, {
      speed: t.id === 'power' || t.id === 'comm' ? 0.55 : 0.22,
      count: 3,
      width: 0.06,
      base: 0.05,
      opacity: 0.85,
    }),
  )
  const flow = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(8, p.pts.length * 4), p.radius * 1.9, 8, false),
    flowMat,
  )
  flow.renderOrder = 4
  root.add(flow)
}

registerPickable(pickGroup, (hit) => {
  const p = hit.object.userData.pipe
  if (!p) return null
  const t = p.meta
  return {
    kind: 'pipe',
    id: `${p.type}-${p.road}`,
    name: `${t.name} · ${p.road}`,
    sub: `埋深 ${t.depth}m · ${t.spec}`,
    tag: '地下管线',
    pos: [p.pts[0][0], p.pts[0][1]],
    height: 1,
    desc:
      `${p.road}下方敷设的${t.name}，规格 ${t.spec}，覆土埋深约 ${t.depth} 米。` +
      `管线位置按《城市工程管线综合规划规范》GB50289 的横断面顺序排布。` +
      `注：为在 10km 尺度下看清分层，画面中的埋深做了 10 倍竖向夸张，此处标注的是真实埋深。`,
    metrics: [
      { label: '管线类型', value: t.name },
      { label: '设计规格', value: t.spec },
      { label: '真实埋深', value: `${t.depth} m` },
      { label: '运行状态', value: '正常' },
    ],
  }
})

/* ---------- 检查井 ---------- */
const shaftGeo = new THREE.CylinderGeometry(0.16, 0.16, 1.0, 8, 1, true)
const shaftMat = new THREE.MeshBasicMaterial({
  color: '#5fe8ff',
  transparent: true,
  opacity: 0.24,
  side: THREE.DoubleSide,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
})
const shafts = new THREE.InstancedMesh(shaftGeo, shaftMat, manholes.length)
shafts.frustumCulled = false
shafts.renderOrder = 5

const capGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.06, 10)
const capMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95 })
const caps = new THREE.InstancedMesh(capGeo, capMat, manholes.length)
caps.frustumCulled = false
caps.renderOrder = 6

const dummy = new THREE.Object3D()
const col = new THREE.Color()
manholes.forEach((m, i) => {
  dummy.position.set(m.x, -0.4, m.z)
  dummy.scale.setScalar(1)
  dummy.updateMatrix()
  shafts.setMatrixAt(i, dummy.matrix)

  dummy.position.set(m.x, 0.18, m.z)
  dummy.updateMatrix()
  caps.setMatrixAt(i, dummy.matrix)
  caps.setColorAt(i, col.set(m.status === 'ok' ? m.type.color : '#ff5c7a'))
})
shafts.instanceMatrix.needsUpdate = true
caps.instanceMatrix.needsUpdate = true
caps.instanceColor.needsUpdate = true
root.add(shafts, caps)

registerPickable(caps, (hit) => {
  const m = manholes[hit.instanceId]
  if (!m) return null
  return {
    kind: 'manhole',
    id: `mh-${hit.instanceId}`,
    name: `${m.type.name}检查井 MH-${String(hit.instanceId).padStart(4, '0')}`,
    sub: m.status === 'ok' ? '井盖状态正常' : '井盖位移告警',
  }
})

/* ---------- 地下基准网格（给地下空间一个可读的参照面） ---------- */
const gridMat = bus.add(
  createFlowMaterial('#ff6bd6', { speed: 0.04, count: 1, width: 0.4, base: 0.16, opacity: 0.4 }),
)
const grid = new THREE.Mesh(new THREE.PlaneGeometry(220, 220, 1, 1), gridMat)
grid.rotation.x = -Math.PI / 2
grid.position.y = -0.62
grid.renderOrder = 2
root.add(grid)

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed }) => {
  if (active.value) bus.tick(elapsed)
})

onBeforeUnmount(() => {
  bus.dispose()
  shaftGeo.dispose()
  capGeo.dispose()
  shaftMat.dispose()
  capMat.dispose()
  shafts.dispose()
  caps.dispose()
  root.traverse((o) => {
    o.geometry?.dispose?.()
    if (o.material && !bus.mats.has(o.material)) o.material.dispose?.()
  })
})

defineExpose({ pipeCount: pipes.length, manholeCount: manholes.length })
</script>

<template>
  <primitive :object="root" />
</template>
