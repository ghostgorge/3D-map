import { describe, expect, it } from 'vitest'
import { rasterVoronoi } from '@/gis/voronoi.js'

const boundary = [
  [0, 0],
  [100, 0],
  [100, 100],
  [0, 100],
]

describe('rasterVoronoi', () => {
  it('空输入返回空结果', () => {
    expect(rasterVoronoi([], [{ center: [0, 0] }]).cells).toEqual([])
    expect(rasterVoronoi(boundary, []).cells).toEqual([])
  })

  it('左右两个中心点把正方形对半分', () => {
    const sites = [{ center: [25, 50] }, { center: [75, 50] }]
    const { cells, areas } = rasterVoronoi(boundary, sites, 5)

    for (const c of cells) expect(c.site).toBe(c.x < 50 ? 0 : 1)
    expect(areas[0]).toBeCloseTo(areas[1], 6)
  })

  it('面积之和 ≈ 区界面积', () => {
    const sites = [{ center: [10, 10] }, { center: [80, 30] }, { center: [40, 90] }]
    const { areas } = rasterVoronoi(boundary, sites, 2)
    const total = areas.reduce((a, b) => a + b, 0)
    // 100×100 单位 × (50m)² = 25 km²
    expect(total).toBeCloseTo(25, 0)
  })
})
