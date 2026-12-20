<script setup>
/**
 * 能源管网图层
 * 变电站 / 热电厂 / 储能站以光柱标注，负荷越高柱体越亮越高；
 * 站点之间用流光管线连接，表示主干供电与供热环网。
 *
 * 数据来自 useDataStore 的 energy 集合：负荷变化时原地改颜色和光柱高度，
 * 站点增删由 CityScene 的 :key 触发整层重建。
 */
import { onBeforeUnmount, watch } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { useDataStore } from '@/composables/useDataStore.js'
import { createBeamMaterial, createFlowMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import { ribbonGeometry } from '@/three/geo.js'
import { registerPickable } from '@/composables/usePicking.js'

const { revs, get, list } = useDataStore()
const bus = new ClockBus()
const root = new THREE.Group()
const nodes = list('energy')
const views = new Map() // id -> 可原地刷新的对象

const colorFor = (load) => (load > 80 ? '#ff5c7a' : load > 65 ? '#ffd35c' : '#b48cff')

/* ---------- 站点 ---------- */
const beamHeight = (load) => 3 + (load / 100) * 12

nodes.forEach((n) => {
  const [x, z] = n.pos
  const color = colorFor(n.load)
  const g = new THREE.Group()
  g.position.set(x, 0, z)

  // 站房体块
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(2.2, 0.9, 2.2),
    new THREE.MeshStandardMaterial({
      color: '#0a1f33',
      emissive: new THREE.Color(color),
      emissiveIntensity: 0.6,
      metalness: 0.6,
      roughness: 0.35,
    }),
  )
  box.position.y = 0.45
  g.add(box)

  // 负荷光柱：高度与负荷成正比
  const beamMat = bus.add(createBeamMaterial(color, { opacity: 0.62, speed: 0.9 }))
  const h = beamHeight(n.load)
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.7, h, 12, 1, true), beamMat)
  beam.position.y = h / 2 + 0.9
  beam.renderOrder = 16
  g.add(beam)

  // 底部脉冲环
  const ringMat = bus.add(
    createPulseRingMaterial(color, { speed: 0.3 + n.load / 260, count: 2, opacity: 0.7 }),
  )
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(11, 11), ringMat)
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.16
  ring.renderOrder = 15
  g.add(ring)

  const hit = new THREE.Mesh(
    new THREE.BoxGeometry(3.4, 4, 3.4),
    new THREE.MeshBasicMaterial({ visible: false }),
  )
  hit.position.y = 2
  g.add(hit)

  root.add(g)
  views.set(n.id, { box, beam, beamMat, ringMat, h0: h, color })

  registerPickable(g, () => {
    const cur = get('energy', n.id) ?? n
    return describe(cur)
  })
})

function describe(n) {
  return {
    kind: 'energy',
    id: n.id,
    name: n.name,
    sub: `${n.cap} · 负荷 ${n.load}%`,
    pos: n.pos,
    height: 2,
    tag: '能源站点',
    desc: `${n.name}，容量 ${n.cap}，当前负荷率 ${n.load}%，已接入城市能源调度平台实时监测。`,
    metrics: [
      { label: '装机容量', value: n.cap },
      { label: '当前负荷', value: `${n.load}%` },
      { label: '运行状态', value: n.load > 80 ? '重载' : '正常' },
      { label: '本月停电', value: '0 次' },
    ],
  }
}

/** 读数变化：只改材质颜色与光柱缩放，不重建几何 */
function sync() {
  for (const n of list('energy')) {
    const v = views.get(n.id)
    if (!v) continue
    const color = colorFor(n.load)
    if (color !== v.color) {
      v.color = color
      v.box.material.emissive.set(color)
      v.beamMat.uniforms.uColor.value.set(color)
      v.ringMat.uniforms.uColor.value.set(color)
    }
    const h = beamHeight(n.load)
    v.beam.scale.y = h / v.h0
    v.beam.position.y = h / 2 + 0.9
    // 脉冲环速度不跟着改：uTime * uSpeed 中途变速会让波纹跳相位
  }
}
watch(() => revs.energy, sync)

/* ---------- 环网连线 ---------- */
const pipeMat = bus.add(
  createFlowMaterial('#b48cff', { speed: 0.28, count: 4, width: 0.07, base: 0.14, opacity: 0.8 }),
)
// 环网走向按站点 id 固定；后端增删站点后缺失的段自动跳过
const ringOrder = ['energy-01', 'energy-05', 'energy-04', 'energy-03', 'energy-06', 'energy-02', 'energy-01']
const posById = new Map(nodes.map((n) => [n.id, n.pos]))
for (let i = 0; i < ringOrder.length - 1; i++) {
  const a = posById.get(ringOrder[i])
  const b = posById.get(ringOrder[i + 1])
  if (!a || !b) continue
  // 折角走线（贴近真实管网的直角敷设）
  const mid = [a[0], b[1]]
  const pipe = new THREE.Mesh(ribbonGeometry([a, mid, b], 0.42, 0.24), pipeMat)
  pipe.renderOrder = 13
  root.add(pipe)
}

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
