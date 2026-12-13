<script setup>
/**
 * 能耗综合显示图层
 *
 * 两部分协同：
 *   1. 建筑本体改按「能耗强度」着色 —— 由 BuildingLayer 的 uMode 完成
 *   2. 这里叠加片区级的能耗总量柱体 + 色带图例锚点
 *
 * 柱高 = 片区日均能耗总量，柱色 = 片区平均能耗强度，
 * 于是"总量大但强度低"（大而节能）和"总量小但强度高"（小而费电）
 * 两种情况可以一眼区分开。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { DISTRICTS, generateBuildings } from '@/data/city.js'
import { createBeamMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import { registerPickable } from '@/composables/usePicking.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

/* ---------- 按片区汇总能耗 ---------- */
const groups = generateBuildings()
const stats = DISTRICTS.map((d) => {
  const items = groups[d.id] ?? []
  let total = 0
  let area = 0
  for (const b of items) {
    total += b.energy
    area += b.w * 50 * (b.d * 50) * b.floors
  }
  return {
    id: d.id,
    name: d.name,
    short: d.short,
    center: d.center,
    count: items.length,
    total, // kWh/日
    area, // m²
    intensity: area > 0 ? total / area : 0, // kWh/m²·日
  }
})

const maxTotal = Math.max(...stats.map((s) => s.total))
const maxIntensity = Math.max(...stats.map((s) => s.intensity))
const minIntensity = Math.min(...stats.map((s) => s.intensity))

/* 与建筑 shader 里 heatRamp 一致的色带，保证图面读数统一 */
const RAMP = [
  new THREE.Color(0.18, 0.92, 0.55),
  new THREE.Color(0.2, 0.8, 0.95),
  new THREE.Color(1.0, 0.83, 0.36),
  new THREE.Color(1.0, 0.54, 0.24),
  new THREE.Color(1.0, 0.23, 0.42),
]
function heat(t) {
  const x = Math.min(0.999, Math.max(0, t)) * (RAMP.length - 1)
  const i = Math.floor(x)
  return RAMP[i].clone().lerp(RAMP[i + 1], x - i)
}

const MAX_H = 34

for (const s of stats) {
  const tI = (s.intensity - minIntensity) / (maxIntensity - minIntensity || 1)
  const color = heat(tI)
  const hex = `#${color.getHexString()}`
  const h = 4 + (s.total / maxTotal) * MAX_H

  const g = new THREE.Group()
  g.position.set(s.center[0], 0, s.center[1])

  // 能耗总量柱体
  const col = new THREE.Mesh(
    new THREE.CylinderGeometry(2.4, 3.2, h, 6),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  col.position.y = h / 2
  col.renderOrder = 24
  g.add(col)

  // 柱体外的流动光壳
  const beamMat = bus.add(createBeamMaterial(hex, { opacity: 0.7, speed: 0.6 + tI * 0.8 }))
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 4.2, h, 12, 1, true), beamMat)
  beam.position.y = h / 2
  beam.renderOrder = 25
  g.add(beam)

  // 顶盖
  const cap = new THREE.Mesh(
    new THREE.CylinderGeometry(3.5, 3.5, 0.22, 12),
    new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1.7) }),
  )
  cap.position.y = h
  cap.renderOrder = 26
  g.add(cap)

  // 地面脉冲环，速度随强度加快
  const ringMat = bus.add(
    createPulseRingMaterial(hex, { speed: 0.25 + tI * 0.55, count: 3, opacity: 0.7 }),
  )
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(26, 26), ringMat)
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.2
  ring.renderOrder = 14
  g.add(ring)

  const hit = new THREE.Mesh(
    new THREE.CylinderGeometry(4.4, 4.4, h, 8),
    new THREE.MeshBasicMaterial({ visible: false }),
  )
  hit.position.y = h / 2
  g.add(hit)

  root.add(g)

  registerPickable(g, () => ({
    kind: 'energyStat',
    id: `energy-${s.id}`,
    name: `${s.name} · 能耗综合`,
    sub: `${(s.total / 10000).toFixed(2)} 万 kWh/日 · 强度 ${s.intensity.toFixed(3)}`,
    pos: s.center,
    height: h / 3.4,
    tag: '能耗综合',
    district: s.id,
    desc: `${s.name}共 ${s.count.toLocaleString('en-US')} 栋建筑，建筑面积约 ${(s.area / 1e4).toFixed(0)} 万㎡，日均综合能耗 ${(s.total / 1e4).toFixed(2)} 万 kWh，单位面积能耗强度 ${s.intensity.toFixed(3)} kWh/㎡·日。`,
    metrics: [
      { label: '日均总能耗', value: `${(s.total / 1e4).toFixed(2)} 万 kWh` },
      { label: '建筑面积', value: `${(s.area / 1e4).toFixed(0)} 万㎡` },
      { label: '能耗强度', value: `${s.intensity.toFixed(3)} kWh/㎡` },
      { label: '强度分位', value: `${Math.round(tI * 100)}%` },
    ],
  }))
}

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

defineExpose({ stats })
</script>

<template>
  <primitive :object="root" />
</template>
