import { describe, expect, it } from 'vitest'
import {
  ORIGIN,
  lngLatToScene,
  sceneToLngLat,
  ringMetrics,
  simplify,
  pointInRing,
  METERS_PER_UNIT,
} from '@/gis/projection.js'
import { CITY } from '@/data/city.js'

describe('projection', () => {
  it('原点投影到 (0,0)', () => {
    const [x, z] = lngLatToScene(ORIGIN.lng, ORIGIN.lat)
    expect(x).toBeCloseTo(0, 9)
    expect(z).toBeCloseTo(0, 9)
  })

  it('经纬度 ⇄ 场景坐标往返无误差', () => {
    for (const [dx, dz] of [
      [0.01, 0],
      [-0.2, 0.15],
      [0.37, -0.28],
    ]) {
      const [lng, lat] = [ORIGIN.lng + dx, ORIGIN.lat + dz]
      const [x, z] = lngLatToScene(lng, lat)
      const [lng2, lat2] = sceneToLngLat(x, z)
      expect(lng2).toBeCloseTo(lng, 10)
      expect(lat2).toBeCloseTo(lat, 10)
    }
  })

  it('尺度符合 README 实测：+0.01° 经度 ≈ 895m，+0.01° 纬度 ≈ 1113m', () => {
    const [x] = lngLatToScene(ORIGIN.lng + 0.01, ORIGIN.lat)
    const [, z] = lngLatToScene(ORIGIN.lng, ORIGIN.lat + 0.01)
    expect(x * METERS_PER_UNIT).toBeCloseTo(895.4, 0)
    expect(-z * METERS_PER_UNIT).toBeCloseTo(1113.2, 0)
  })

  it('约定：向东 +X，向北 -Z', () => {
    expect(lngLatToScene(ORIGIN.lng + 0.01, ORIGIN.lat)[0]).toBeGreaterThan(0)
    expect(lngLatToScene(ORIGIN.lng, ORIGIN.lat + 0.01)[1]).toBeLessThan(0)
  })

  it('投影原点与 data/city.js 的 CITY.origin 一致（否则 GIS 图层整体错位）', () => {
    expect(ORIGIN).toEqual(CITY.origin)
  })
})

describe('ringMetrics', () => {
  const square = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ]

  it('正方形的重心、包围盒、面积', () => {
    const m = ringMetrics(square)
    expect(m.center[0]).toBeCloseTo(5)
    expect(m.center[1]).toBeCloseTo(5)
    expect(m.bounds).toEqual({ minX: 0, maxX: 10, minZ: 0, maxZ: 10 })
    expect(m.areaUnits).toBeCloseTo(100)
    // 100 单位² × 50m × 50m = 0.25 km²
    expect(m.areaKm2).toBeCloseTo(0.25)
  })

  it('环的绕向不影响面积与重心', () => {
    const m = ringMetrics([...square].reverse())
    expect(m.areaUnits).toBeCloseTo(100)
    expect(m.center[0]).toBeCloseTo(5)
  })

  it('退化多边形退回包围盒中心', () => {
    const m = ringMetrics([
      [0, 0],
      [4, 0],
      [8, 0],
    ])
    expect(m.areaUnits).toBe(0)
    expect(m.center).toEqual([4, 0])
  })
})

describe('simplify (Douglas-Peucker)', () => {
  it('去掉共线点，保留首尾与拐点', () => {
    const line = [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [3, 1],
      [3, 2],
    ]
    expect(simplify(line, 0.01)).toEqual([
      [0, 0],
      [3, 0],
      [3, 2],
    ])
  })

  it('少于 3 个点原样返回', () => {
    const pts = [
      [0, 0],
      [1, 1],
    ]
    expect(simplify(pts)).toBe(pts)
  })
})

describe('pointInRing', () => {
  const tri = [
    [0, 0],
    [10, 0],
    [0, 10],
  ]
  it('内部 / 外部判断', () => {
    expect(pointInRing(2, 2, tri)).toBe(true)
    expect(pointInRing(8, 8, tri)).toBe(false)
    expect(pointInRing(-1, 1, tri)).toBe(false)
  })
})
