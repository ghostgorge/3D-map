<script setup>
/**
 * 中华水上古城
 * 方岛台地 + 城墙与四门角楼 + 十字大街，
 * 是整个场景的视觉与叙事中心（光岳楼由 LandmarkLayer 放置于原点）。
 *
 * 岛的轮廓取自 GIS 实测（ANCIENT_RING，1.26km × 1.20km）。
 * 真实古城并非以光岳楼为几何中心，西墙比东墙离楼更远一些，
 * 这个偏心是真实的，不要"修正"成正方形。
 */
import { onBeforeUnmount } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { ANCIENT_RING, CITY } from '@/data/city.js'
import { createFlowMaterial, createWallMaterial, ClockBus } from '@/three/shaders.js'
import { polygonGeometry, ribbonGeometry, wallGeometry } from '@/three/geo.js'
import { useLayerActive } from '@/composables/useLayerActive.js'

const bus = new ClockBus()
const root = new THREE.Group()
const IB = CITY.island
const RING = ANCIENT_RING
const LOOP = [...RING, RING[0]]
const DECK = 0.34 // 台地标高

/* ---------- 岛台地：顶面 + 侧壁 ---------- */
const deckMat = new THREE.MeshStandardMaterial({
  color: '#0a1c2c',
  emissive: '#1b5c85',
  emissiveIntensity: 0.32,
  roughness: 0.9,
  metalness: 0.05,
})
const deck = new THREE.Mesh(polygonGeometry(RING), deckMat)
deck.position.y = DECK
root.add(deck)

const skirt = new THREE.Mesh(wallGeometry(LOOP, DECK), deckMat)
skirt.renderOrder = 2
root.add(skirt)

/* ---------- 城墙 ---------- */
const wallSolid = new THREE.Mesh(
  wallSolidGeometry(RING, 0.9, 0.55),
  new THREE.MeshStandardMaterial({
    color: '#16283a',
    emissive: '#b0651f',
    emissiveIntensity: 0.42,
    roughness: 0.85,
  }),
)
wallSolid.position.y = DECK
root.add(wallSolid)

// 墙顶流光
const capMat = bus.add(
  createFlowMaterial('#ffb454', { speed: 0.09, count: 2, width: 0.1, base: 0.5, opacity: 0.95 }),
)
const cap = new THREE.Mesh(ribbonGeometry(LOOP, 0.7, 1.26), capMat)
cap.renderOrder = 12
root.add(cap)

// 城墙上方的光幕（强化古城范围）
const auraMat = bus.add(createWallMaterial('#ffd35c', { opacity: 0.3, flow: 0.14 }))
const aura = new THREE.Mesh(wallGeometry(LOOP, 3.4), auraMat)
aura.position.y = 1.26
aura.renderOrder = 12
root.add(aura)

/**
 * 沿闭合折线生成有厚度的墙体（内外两片 + 顶面）
 */
function wallSolidGeometry(pts, height, thickness) {
  const p = [...pts, pts[0]]
  const pos = []
  const idx = []
  const uv = []
  const t = thickness / 2

  for (let i = 0; i < p.length; i++) {
    const prev = p[Math.max(0, i - 1)]
    const next = p[Math.min(p.length - 1, i + 1)]
    let dx = next[0] - prev[0]
    let dz = next[1] - prev[1]
    const l = Math.hypot(dx, dz) || 1
    dx /= l
    dz /= l
    const nx = -dz * t
    const nz = dx * t
    const [x, z] = p[i]
    // 外下、外上、内下、内上
    pos.push(x + nx, 0, z + nz, x + nx, height, z + nz, x - nx, 0, z - nz, x - nx, height, z - nz)
    const u = i / (p.length - 1)
    uv.push(u, 0, u, 1, u, 0, u, 1)
  }
  for (let i = 0; i < p.length - 1; i++) {
    const a = i * 4
    const b = a + 4
    // 外侧
    idx.push(a, a + 1, b, a + 1, b + 1, b)
    // 内侧
    idx.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3)
    // 顶面
    idx.push(a + 1, a + 3, b + 1, a + 3, b + 3, b + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/* ---------- 四座角楼（落在古城外接矩形的四角） ---------- */
const towerMat = new THREE.MeshStandardMaterial({
  color: '#1d3145',
  emissive: '#ff8a4c',
  emissiveIntensity: 0.65,
  roughness: 0.7,
})
const roofMat = new THREE.MeshStandardMaterial({
  color: '#12283c',
  emissive: '#3fd0ff',
  emissiveIntensity: 0.75,
  metalness: 0.4,
})
for (const [x, z] of [
  [IB.minX, IB.minZ],
  [IB.maxX, IB.minZ],
  [IB.maxX, IB.maxZ],
  [IB.minX, IB.maxZ],
]) {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.0, 1.1), towerMat)
  body.position.y = 0.5
  g.add(body)
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.95, 0.5, 4, 1), roofMat)
  roof.rotation.y = Math.PI / 4
  roof.position.y = 1.25
  g.add(roof)
  g.position.set(x, DECK, z)
  root.add(g)
}

/* ---------- 四座城门楼（四条大街出墙处，以光岳楼为轴） ---------- */
for (const [x, z, ry] of [
  [0, IB.minZ, 0],
  [0, IB.maxZ, 0],
  [IB.minX, 0, Math.PI / 2],
  [IB.maxX, 0, Math.PI / 2],
]) {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.1, 1.0), towerMat)
  body.position.y = 0.55
  g.add(body)
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 1.3, 0.55, 4, 1), roofMat)
  roof.rotation.y = Math.PI / 4
  roof.position.y = 1.38
  g.add(roof)
  g.position.set(x, DECK, z)
  g.rotation.y = ry
  root.add(g)
}

/* ---------- 十字大街（楼东、楼西、楼南、楼北四条大街） ---------- */
const streetMat = bus.add(
  createFlowMaterial('#ffd35c', { speed: 0.18, count: 6, width: 0.1, base: 0.28, opacity: 0.9 }),
)
for (const pts of [
  [
    [IB.minX, 0],
    [IB.maxX, 0],
  ],
  [
    [0, IB.minZ],
    [0, IB.maxZ],
  ],
]) {
  const s = new THREE.Mesh(ribbonGeometry(pts, 0.9, DECK + 0.02), streetMat)
  s.renderOrder = 11
  root.add(s)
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
</script>

<template>
  <primitive :object="root" />
</template>
