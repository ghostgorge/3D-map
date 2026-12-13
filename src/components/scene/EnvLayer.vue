<script setup>
/**
 * 生态环境图层
 * 六个空气质量微站（颜色按 AQI 分级）+ 全域漂浮的大气粒子层。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { CITY, ENV_STATIONS, mulberry32 } from '@/data/city.js'
import { createBeamMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import { registerPickable } from '@/composables/usePicking.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()

const aqiColor = (aqi) =>
  aqi <= 50 ? '#7dffb0' : aqi <= 100 ? '#ffd35c' : aqi <= 150 ? '#ff8a4c' : '#ff5c7a'
const aqiLevel = (aqi) =>
  aqi <= 50 ? '优' : aqi <= 100 ? '良' : aqi <= 150 ? '轻度污染' : '中度污染'

/* ---------- 微站 ---------- */
ENV_STATIONS.forEach((s, i) => {
  const [x, z] = s.pos
  const color = aqiColor(s.aqi)
  const g = new THREE.Group()
  g.position.set(x, 0, z)

  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.09, 0.13, 1.6, 6),
    new THREE.MeshStandardMaterial({
      color: '#0d2a3d',
      emissive: new THREE.Color(color),
      emissiveIntensity: 0.8,
    }),
  )
  pole.position.y = 0.8
  g.add(pole)

  const bulb = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.42, 0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity: 0.9 }),
  )
  bulb.position.y = 1.95
  g.add(bulb)
  g.userData.bulb = bulb

  const beamMat = bus.add(createBeamMaterial(color, { opacity: 0.4, speed: 0.5 }))
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, 9, 10, 1, true), beamMat)
  beam.position.y = 5
  beam.renderOrder = 16
  g.add(beam)

  const ringMat = bus.add(createPulseRingMaterial(color, { speed: 0.26, count: 2, opacity: 0.55 }))
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(13, 13), ringMat)
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.14
  ring.renderOrder = 15
  g.add(ring)

  const hit = new THREE.Mesh(
    new THREE.BoxGeometry(2.4, 3, 2.4),
    new THREE.MeshBasicMaterial({ visible: false }),
  )
  hit.position.y = 1.5
  g.add(hit)

  root.add(g)

  registerPickable(g, () => ({
    kind: 'env',
    id: `env-${i}`,
    name: s.name,
    sub: `AQI ${s.aqi} · ${aqiLevel(s.aqi)}`,
    pos: s.pos,
    height: 1,
    tag: '空气质量微站',
    desc: `${s.name}实时监测数据：AQI ${s.aqi}（${aqiLevel(s.aqi)}），PM2.5 浓度 ${s.pm25} μg/m³，数据每 5 分钟上报一次。`,
    metrics: [
      { label: 'AQI', value: String(s.aqi) },
      { label: '等级', value: aqiLevel(s.aqi) },
      { label: 'PM2.5', value: `${s.pm25} μg/m³` },
      { label: '数据时延', value: '4.2 min' },
    ],
  }))
})

/* ---------- 大气粒子层 ---------- */
const P = 2600
const rand = mulberry32(4242)
const pos = new Float32Array(P * 3)
const seed = new Float32Array(P)
for (let i = 0; i < P; i++) {
  pos[i * 3] = (rand() - 0.5) * CITY.extent * 2.2
  pos[i * 3 + 1] = rand() * 34 + 1
  pos[i * 3 + 2] = (rand() - 0.5) * CITY.extent * 2.2
  seed[i] = rand()
}
const pGeo = new THREE.BufferGeometry()
pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
pGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))

const pMat = new THREE.ShaderMaterial({
  uniforms: {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color('#7dffb0') },
  },
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `
    uniform float uTime;
    attribute float aSeed;
    varying float vA;
    void main() {
      vec3 p = position;
      // 缓慢上浮 + 横向漂移
      p.y = mod(p.y + uTime * (0.25 + aSeed * 0.5), 36.0) + 1.0;
      p.x += sin(uTime * 0.16 + aSeed * 30.0) * 3.0;
      p.z += cos(uTime * 0.12 + aSeed * 22.0) * 3.0;

      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_PointSize = (14.0 + aSeed * 16.0) / -mv.z * 6.0;
      gl_Position = projectionMatrix * mv;

      // 高空渐隐
      vA = (1.0 - smoothstep(16.0, 36.0, p.y)) * (0.16 + aSeed * 0.34);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    varying float vA;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      float a = smoothstep(0.5, 0.0, d) * vA;
      gl_FragColor = vec4(uColor, a);
    }
  `,
})
const points = new THREE.Points(pGeo, pMat)
points.frustumCulled = false
points.renderOrder = 18
root.add(points)

const { onBeforeRender } = useLoop()
const active = useLayerActive()
onBeforeRender(({ elapsed }) => {
  if (!active.value) return
  bus.tick(elapsed)
  pMat.uniforms.uTime.value = elapsed
  // 微站指示球缓慢旋转
  for (const child of root.children) {
    const b = child.userData?.bulb
    if (b) {
      b.rotation.y = elapsed * 0.6
      b.rotation.x = elapsed * 0.35
    }
  }
})

onBeforeUnmount(() => {
  bus.dispose()
  pGeo.dispose()
  pMat.dispose()
  root.traverse((o) => {
    o.geometry?.dispose?.()
    if (o.material && !bus.mats.has(o.material)) o.material.dispose?.()
  })
})
</script>

<template>
  <primitive :object="root" />
</template>
