import * as THREE from 'three'

/**
 * 为静态 InstancedMesh 加速射线检测。
 *
 * three 自带的 InstancedMesh.raycast 对每个实例都要：读矩阵 → 矩阵相乘 →
 * 套一个临时 Mesh 做完整检测（包围球 → 包围盒 → 三角形）。建筑约 1.8 万栋，
 * 每次悬停检测都把这条路走一遍。
 *
 * 这里预先把每个实例的包围球（中心 + 半径²）摊平进 Float32Array，
 * 检测时先用几行纯算术的"射线-球"测试排除绝大多数实例，
 * 只对少数候选走与 three 完全相同的精确检测，所以命中结果（距离、点、面、instanceId）不变。
 *
 * 前提：实例矩阵在调用后不再改变（建筑是静态的）。若改了，重新调用一次即可。
 */

const _inv = new THREE.Matrix4()
const _ray = new THREE.Ray()
const _local = new THREE.Matrix4()
const _world = new THREE.Matrix4()
const _sphere = new THREE.Sphere()
const _hits = []

export function accelerateInstancedRaycast(mesh) {
  const geo = mesh.geometry
  if (!geo.boundingSphere) geo.computeBoundingSphere()
  if (!mesh.boundingSphere) mesh.computeBoundingSphere()

  const n = mesh.count
  const centers = new Float32Array(n * 3)
  const radii2 = new Float32Array(n)
  const m = new THREE.Matrix4()

  for (let i = 0; i < n; i++) {
    mesh.getMatrixAt(i, m)
    _sphere.copy(geo.boundingSphere).applyMatrix4(m)
    centers[i * 3] = _sphere.center.x
    centers[i * 3 + 1] = _sphere.center.y
    centers[i * 3 + 2] = _sphere.center.z
    radii2[i] = _sphere.radius * _sphere.radius
  }

  // 精确检测用的替身，与 three 内部做法一致
  const proxy = new THREE.Mesh(geo, mesh.material)

  mesh.raycast = function raycast(raycaster, intersects) {
    if (this.material === undefined) return

    // 整体包围球（与 three 相同的第一道剔除）
    _sphere.copy(this.boundingSphere).applyMatrix4(this.matrixWorld)
    if (!raycaster.ray.intersectsSphere(_sphere)) return

    // 射线转到网格局部空间，实例包围球就在这个空间里
    _inv.copy(this.matrixWorld).invert()
    _ray.copy(raycaster.ray).applyMatrix4(_inv)
    const ox = _ray.origin.x
    const oy = _ray.origin.y
    const oz = _ray.origin.z
    const dx = _ray.direction.x
    const dy = _ray.direction.y
    const dz = _ray.direction.z

    proxy.material = this.material
    for (let i = 0; i < n; i++) {
      const j = i * 3
      const cx = centers[j] - ox
      const cy = centers[j + 1] - oy
      const cz = centers[j + 2] - oz
      const r2 = radii2[i]
      const t = cx * dx + cy * dy + cz * dz
      const d2 = cx * cx + cy * cy + cz * cz - t * t
      if (d2 > r2) continue // 射线离球心太远
      if (t < 0 && cx * cx + cy * cy + cz * cz > r2) continue // 球在射线背后

      this.getMatrixAt(i, _local)
      _world.multiplyMatrices(this.matrixWorld, _local)
      proxy.matrixWorld = _world
      _hits.length = 0
      proxy.raycast(raycaster, _hits)
      for (const hit of _hits) {
        hit.instanceId = i
        hit.object = this
        intersects.push(hit)
      }
    }
    _hits.length = 0
  }

  return mesh
}
