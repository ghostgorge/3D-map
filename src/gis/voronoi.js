import { pointInRing } from './projection.js'

/**
 * 栅格化的最近邻分区（泰森多边形近似）
 *
 * 高德只给街道中心点、不给街道边界，所以街道的势力范围只能推算。
 * 这里用"在区界内打网格 → 每格归给最近的街道中心"的办法逼近泰森多边形，
 * 比自己写 Fortune 扫描线 + 多边形裁剪简单得多，边界锯齿由网格步长控制。
 *
 * 界面上必须标注这是近似结果 —— 它不是官方行政边界。
 *
 * @param {[number,number][]} boundary 区界环（场景坐标）
 * @param {{name:string, center:[number,number]}[]} sites 街道中心点
 * @param {number} step 网格步长（场景单位，1 单位 = 50m）
 */
export function rasterVoronoi(boundary, sites, step = 6) {
  if (!boundary?.length || !sites?.length) return { cells: [], step, bounds: null }

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of boundary) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }

  const cells = []
  const counts = new Array(sites.length).fill(0)

  for (let x = minX; x <= maxX; x += step) {
    for (let z = minZ; z <= maxZ; z += step) {
      const cx = x + step / 2
      const cz = z + step / 2
      if (!pointInRing(cx, cz, boundary)) continue

      // 最近的街道中心
      let best = -1
      let bestD = Infinity
      for (let i = 0; i < sites.length; i++) {
        const dx = cx - sites[i].center[0]
        const dz = cz - sites[i].center[1]
        const d = dx * dx + dz * dz
        if (d < bestD) {
          bestD = d
          best = i
        }
      }
      if (best < 0) continue

      counts[best]++
      cells.push({ x: cx, z: cz, site: best })
    }
  }

  // 每个街道的近似面积（网格数 × 网格面积）
  const cellKm2 = ((step * 50) ** 2) / 1e6
  const areas = counts.map((c) => c * cellKm2)

  return { cells, step, areas, bounds: { minX, maxX, minZ, maxZ } }
}
