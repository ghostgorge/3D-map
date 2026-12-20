<script setup>
/**
 * 交通流动（OD 流向）图层
 *
 * 与「交通流量」图层的区别：
 *   交通流量  = 路段级，车辆在真实路网上跑，回答"哪条路堵"
 *   交通流动  = 组团级，通勤 OD 抛物线，回答"人从哪来、到哪去"
 *
 * 线宽与粒子数按 OD 量分级，早晚高峰用潮汐系数调制强度。
 *
 * 数据来自 useDataStore 的 od 集合。线宽按首次构建时的量级确定；
 * 量级变化只体现在详情卡读数里，增删 OD 对由 CityScene 的 :key 整层重建。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { useDataStore } from '@/composables/useDataStore.js'
import { createFlowMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import { arcCurve } from '@/three/geo.js'
import { registerPickable } from '@/composables/usePicking.js'

const { get, list } = useDataStore()
const bus = new ClockBus()
const root = new THREE.Group()

const odFlows = list('od')
const maxVol = Math.max(1e-6, ...odFlows.map((f) => f.volume))
const curves = []
const flows = []

/* 量级 → 配色：小流量青、中流量黄、大流量橙红 */
function volColor(v) {
  const t = v / maxVol
  return t > 0.78 ? '#ff6b3d' : t > 0.5 ? '#ffd35c' : '#5fe8ff'
}

const pickGroup = new THREE.Group()
root.add(pickGroup)

odFlows.forEach((f, i) => {
  const color = volColor(f.volume)
  const t = f.volume / maxVol
  // 量越大抬得越高，避免多条流线在中段挤在一起
  const curve = arcCurve(f.from, f.to, 0.22 + t * 0.16)
  curves.push(curve)

  // 底衬管
  const base = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 72, 0.1 + t * 0.16, 8, false),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(color),
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  )
  base.renderOrder = 19
  base.userData.od = f
  pickGroup.add(base)

  // 流向光带
  const flowMat = bus.add(
    createFlowMaterial(color, {
      speed: 0.2 + t * 0.2,
      count: Math.max(1, Math.round(t * 3)),
      width: 0.05,
      base: 0.0,
      opacity: 1,
    }),
  )
  const flow = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 96, 0.22 + t * 0.3, 8, false),
    flowMat,
  )
  flow.renderOrder = 20
  root.add(flow)
  flows.push({ mat: flowMat, vol: f.volume })

  // 起点扩散环 / 终点汇聚环
  const startMat = bus.add(createPulseRingMaterial(color, { speed: 0.5, count: 2, opacity: 0.7 }))
  const start = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), startMat)
  start.rotation.x = -Math.PI / 2
  start.position.set(f.from[0], 0.24, f.from[1])
  start.renderOrder = 15
  root.add(start)
})

registerPickable(pickGroup, (hit) => {
  const base = hit.object.userData.od
  if (!base) return null
  const f = get('od', base.id) ?? base
  const total = list('od').reduce((s, x) => s + x.volume, 0) || 1
  return {
    kind: 'od',
    id: f.id,
    name: f.label,
    sub: `日均 ${f.volume} 万人次`,
    tag: '通勤 OD',
    pos: [(f.from[0] + f.to[0]) / 2, (f.from[1] + f.to[1]) / 2],
    height: 4,
    desc: `${f.label} 方向的通勤流，日均出行量约 ${f.volume} 万人次，早高峰 7:00-9:00 集中度最高。`,
    metrics: [
      { label: '日均流量', value: `${f.volume} 万人次` },
      { label: '占比', value: `${((f.volume / total) * 100).toFixed(1)}%` },
      { label: '主要方式', value: '小汽车 / 公交' },
      { label: '高峰时段', value: '07:00–09:00' },
    ],
  }
})

/* ---------- 潮汐调制：模拟早晚高峰的强弱变化 ---------- */
const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => {
  bus.tick(elapsed)
  // 一个完整"潮汐周期"压缩到 24 秒，便于演示
  const tide = 0.55 + 0.45 * (Math.sin(elapsed * ((Math.PI * 2) / 24)) * 0.5 + 0.5)
  for (const f of flows) {
    f.mat.uniforms.uOpacity.value = tide
    f.mat.uniforms.uSpeed.value = 0.14 + tide * 0.28
  }
})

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
