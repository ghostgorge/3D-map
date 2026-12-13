import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { accelerateInstancedRaycast } from '@/three/instancedRaycast.js'
import { DISTRICTS, generateBuildings } from '@/data/city.js'

/** 按 BuildingLayer 的方式搭出真实建筑实例 */
function buildCity() {
  const VE = 2.4
  const groups = generateBuildings()
  const scene = new THREE.Scene()
  const box = new THREE.BoxGeometry(1, 1, 1)
  const d = new THREE.Object3D()
  const meshes = []
  for (const di of DISTRICTS) {
    const items = groups[di.id]
    if (!items?.length) continue
    const m = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial(), items.length)
    items.forEach((b, i) => {
      d.position.set(b.x, (b.h * VE) / 2, b.z)
      d.rotation.set(0, b.rot, 0)
      d.scale.set(b.w, b.h * VE, b.d)
      d.updateMatrix()
      m.setMatrixAt(i, d.matrix)
    })
    scene.add(m)
    meshes.push(m)
  }
  scene.updateMatrixWorld(true)
  return { scene, meshes }
}

const key = (h) => `${h.object.id}:${h.instanceId}:${h.distance.toFixed(6)}:${h.faceIndex}`

describe('accelerateInstancedRaycast', () => {
  const { meshes } = buildCity()
  const cam = new THREE.PerspectiveCamera(42, 16 / 9, 0.5, 4000)
  const rc = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  const castAll = () => rc.intersectObjects(meshes, false)
  const rays = []
  for (const [pos, target] of [
    [
      [45, 200, 285],
      [45, 0, -18],
    ],
    [
      [20, 40, 60],
      [0, 0, 0],
    ],
    [
      [-120, 15, 30],
      [60, 5, -40],
    ],
  ]) {
    for (let i = 0; i < 60; i++)
      rays.push([pos, target, Math.sin(i * 1.7) * 0.9, Math.cos(i * 2.3) * 0.9])
  }

  function runAll() {
    return rays.map(([pos, target, x, y]) => {
      cam.position.set(...pos)
      cam.lookAt(...target)
      cam.updateMatrixWorld()
      ndc.set(x, y)
      rc.setFromCamera(ndc, cam)
      return castAll().map(key)
    })
  }

  it('与 three 原生实现的命中结果完全一致', () => {
    const native = runAll()
    for (const m of meshes) accelerateInstancedRaycast(m)
    const fast = runAll()
    expect(fast).toEqual(native)
    // 确认样本里确实有命中，不是两边都空
    expect(native.filter((h) => h.length).length).toBeGreaterThan(30)
  })
})
