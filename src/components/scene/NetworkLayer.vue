<script setup>
/**
 * 数据链路图层
 * 以城市大数据中心为枢纽的政务专网飞线，抛物线管道 + 沿线奔跑的数据包。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { FLYLINES } from '@/data/city.js'
import { createFlowMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import { arcCurve } from '@/three/geo.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

const curves = []

FLYLINES.forEach((f, i) => {
  const curve = arcCurve(f.from, f.to, 0.3)
  curves.push(curve)

  // 管道本体：淡色底
  const tube = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 64, 0.09, 6, false),
    new THREE.MeshBasicMaterial({
      color: '#00e5ff',
      transparent: true,
      opacity: 0.16,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  )
  tube.renderOrder = 19
  root.add(tube)

  // 流光层：TubeGeometry 的 uv.x 沿管道方向，正好喂给 flow shader
  const flowMat = bus.add(
    createFlowMaterial('#5fe8ff', {
      speed: 0.32 + (i % 3) * 0.06,
      count: 2,
      width: 0.045,
      base: 0.0,
      opacity: 1,
    }),
  )
  const flow = new THREE.Mesh(new THREE.TubeGeometry(curve, 96, 0.2, 8, false), flowMat)
  flow.renderOrder = 20
  root.add(flow)

  // 两端落点光环
  for (const p of [f.from, f.to]) {
    const ringMat = bus.add(
      createPulseRingMaterial('#00e5ff', { speed: 0.5, count: 2, opacity: 0.6 }),
    )
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), ringMat)
    ring.rotation.x = -Math.PI / 2
    ring.position.set(p[0], 0.2, p[1])
    ring.renderOrder = 15
    root.add(ring)
  }
})

/* ---------- 数据包（沿飞线运动的发光点） ---------- */
const PACKETS = 96
const packetGeo = new THREE.SphereGeometry(0.22, 8, 6)
const packetMat = new THREE.MeshBasicMaterial({
  color: '#c9f7ff',
  transparent: true,
  opacity: 0.95,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
})
const packets = new THREE.InstancedMesh(packetGeo, packetMat, PACKETS)
packets.frustumCulled = false
packets.renderOrder = 21
root.add(packets)

const pkts = []
for (let i = 0; i < PACKETS; i++) {
  pkts.push({
    curve: i % curves.length,
    t: Math.random(),
    speed: 0.1 + Math.random() * 0.16,
  })
}

const dummy = new THREE.Object3D()
const v = new THREE.Vector3()

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed, delta }) => {
  if (!active.value) return
  bus.tick(elapsed)
  const dt = Math.min(delta, 0.05)
  for (let i = 0; i < PACKETS; i++) {
    const p = pkts[i]
    p.t += p.speed * dt
    if (p.t > 1) p.t -= 1
    curves[p.curve].getPointAt(p.t, v)
    dummy.position.copy(v)
    // 中段更大，模拟“高空传输”
    dummy.scale.setScalar(0.7 + Math.sin(p.t * Math.PI) * 0.7)
    dummy.updateMatrix()
    packets.setMatrixAt(i, dummy.matrix)
  }
  packets.instanceMatrix.needsUpdate = true
})

onBeforeUnmount(() => {
  bus.dispose()
  packetGeo.dispose()
  packetMat.dispose()
  packets.dispose()
  root.traverse((o) => {
    o.geometry?.dispose?.()
    if (o.material && !bus.mats.has(o.material)) o.material.dispose?.()
  })
})
</script>

<template>
  <primitive :object="root" />
</template>
