/**
 * 经纬度 ⇄ 场景坐标
 *
 * 高德返回的是 GCJ-02 经纬度。整套场景只做「相对原点的平面投影」，
 * 不与任何其他坐标系的数据混用，所以不需要转 WGS-84 —— 保持 GCJ-02
 * 内部自洽即可，也避免引入偏移纠正带来的额外误差。
 *
 * 投影方式：以原点（城市包 origin，东昌府区为光岳楼）为切点的等距圆柱投影（Equirectangular）。
 * 在 ±10km 这个尺度上，它与 Web Mercator 的差异不足 0.1%，
 * 但没有 Mercator 的纬度拉伸，量算面积和距离更直观。
 */

const R = 6378137 // WGS-84 长半轴，米
const DEG = Math.PI / 180

import { CITY_PKG } from '../data/cityPackage.js'

/**
 * 场景原点 = 城市包 city.json 的 origin（GCJ-02）。
 * geometry.json 由 scripts/build-city.js 以同一个原点生成，两者必须一致，
 * 否则 GIS 图层会和内置的水系/路网整体错位。VITE_ORIGIN_* 只用于临时调试。
 */
// import.meta.env 只在 Vite 里存在；本文件也会被 server/ 在 Node 下直接导入，
// 那时退回进程环境变量。
const ENV = import.meta.env ?? globalThis.process?.env ?? {}
export const ORIGIN = {
  lng: Number(ENV.VITE_ORIGIN_LNG) || CITY_PKG.origin.lng,
  lat: Number(ENV.VITE_ORIGIN_LAT) || CITY_PKG.origin.lat,
}

/** 1 单位对应的米数，来自城市包（默认 50） */
export const METERS_PER_UNIT = CITY_PKG.metersPerUnit

// 该纬度上 1° 经度对应的米数（随纬度收缩）
const mPerDegLng = () => R * DEG * Math.cos(ORIGIN.lat * DEG)
const mPerDegLat = () => R * DEG

/**
 * 经纬度 → 场景 XZ（单位：场景单位）
 * 约定：+X 向东，-Z 向北（Three.js 右手系里 -Z 是"前方"，正好对应正北）
 */
export function lngLatToScene(lng, lat) {
  const x = ((lng - ORIGIN.lng) * mPerDegLng()) / METERS_PER_UNIT
  const z = -((lat - ORIGIN.lat) * mPerDegLat()) / METERS_PER_UNIT
  return [x, z]
}

/** 场景 XZ → 经纬度 */
export function sceneToLngLat(x, z) {
  const lng = ORIGIN.lng + (x * METERS_PER_UNIT) / mPerDegLng()
  const lat = ORIGIN.lat - (z * METERS_PER_UNIT) / mPerDegLat()
  return [lng, lat]
}

/** 批量转换一条经纬度环，返回 [[x,z], ...] */
export function ringToScene(ring) {
  const out = new Array(ring.length)
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]
    // 兼容 [lng,lat] 数组、{lng,lat} 对象、以及 AMap.LngLat 实例
    const lng = Array.isArray(p) ? p[0] : (p.lng ?? p.getLng?.())
    const lat = Array.isArray(p) ? p[1] : (p.lat ?? p.getLat?.())
    out[i] = lngLatToScene(lng, lat)
  }
  return out
}

/** 折线抽稀（Douglas-Peucker），把上万点的行政边界压到可渲染的量级 */
export function simplify(points, tolerance = 0.12) {
  if (points.length < 3) return points

  const sqTol = tolerance * tolerance
  const sqSegDist = (p, a, b) => {
    let x = a[0]
    let y = a[1]
    let dx = b[0] - x
    let dy = b[1] - y
    if (dx !== 0 || dy !== 0) {
      const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy)
      if (t > 1) {
        x = b[0]
        y = b[1]
      } else if (t > 0) {
        x += dx * t
        y += dy * t
      }
    }
    dx = p[0] - x
    dy = p[1] - y
    return dx * dx + dy * dy
  }

  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]

  while (stack.length) {
    const [first, last] = stack.pop()
    let maxSq = 0
    let index = -1
    for (let i = first + 1; i < last; i++) {
      const sq = sqSegDist(points[i], points[first], points[last])
      if (sq > maxSq) {
        index = i
        maxSq = sq
      }
    }
    if (maxSq > sqTol && index > 0) {
      keep[index] = 1
      stack.push([first, index], [index, last])
    }
  }

  return points.filter((_, i) => keep[i])
}

/** 多边形环的重心与包围盒（用于放标签、算相机聚焦） */
export function ringMetrics(ring) {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  let cx = 0
  let cz = 0
  let area = 0

  for (let i = 0; i < ring.length; i++) {
    const [x1, z1] = ring[i]
    const [x2, z2] = ring[(i + 1) % ring.length]
    const cross = x1 * z2 - x2 * z1
    area += cross
    cx += (x1 + x2) * cross
    cz += (z1 + z2) * cross
    if (x1 < minX) minX = x1
    if (x1 > maxX) maxX = x1
    if (z1 < minZ) minZ = z1
    if (z1 > maxZ) maxZ = z1
  }

  area /= 2
  // 退化多边形（面积≈0）时退回包围盒中心
  if (Math.abs(area) < 1e-6) {
    return {
      center: [(minX + maxX) / 2, (minZ + maxZ) / 2],
      bounds: { minX, maxX, minZ, maxZ },
      areaUnits: 0,
      areaKm2: 0,
    }
  }

  cx /= 6 * area
  cz /= 6 * area
  const areaUnits = Math.abs(area)
  return {
    center: [cx, cz],
    bounds: { minX, maxX, minZ, maxZ },
    areaUnits,
    areaKm2: (areaUnits * METERS_PER_UNIT * METERS_PER_UNIT) / 1e6,
  }
}

/** 点是否在多边形内（射线法），用于把建筑/POI 归属到街道 */
export function pointInRing(x, z, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
