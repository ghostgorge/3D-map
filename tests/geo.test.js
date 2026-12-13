import { describe, expect, it } from 'vitest'
import { createPolylineSampler, polylineLength, samplePolyline } from '@/three/geo.js'
import { ROADS } from '@/data/city.js'

describe('createPolylineSampler', () => {
  const L = [
    [0, 0],
    [10, 0],
    [10, 10],
  ]

  it('长度与 polylineLength 一致', () => {
    expect(createPolylineSampler(L).length).toBeCloseTo(polylineLength(L))
  })

  it('按弧长取点与方向', () => {
    const s = createPolylineSampler(L)
    const o = {}
    expect(s.sample(0.25, o)).toMatchObject({ x: 5, z: 0, dirX: 1, dirZ: 0 })
    expect(s.sample(0.75, o)).toMatchObject({ x: 10, z: 5, dirX: 0, dirZ: 1 })
  })

  it('t 超出 [0,1) 时取模回绕（含负数）', () => {
    const s = createPolylineSampler(L)
    const a = s.sample(0.25, {})
    expect(s.sample(1.25, {})).toEqual(a)
    expect(s.sample(-0.75, {})).toEqual(a)
  })

  it('写入调用方提供的 out 对象，不分配新对象', () => {
    const out = {}
    expect(createPolylineSampler(L).sample(0.5, out)).toBe(out)
  })

  it('退化输入（单点 / 零长度）不抛错', () => {
    expect(createPolylineSampler([[3, 4]]).sample(0.5, {})).toMatchObject({ x: 3, z: 4 })
    expect(
      createPolylineSampler([
        [1, 1],
        [1, 1],
      ]).sample(0.5, {}),
    ).toMatchObject({ x: 1, z: 1 })
  })

  it('在全部真实路网上与旧版 samplePolyline 结果一致', () => {
    for (const r of ROADS) {
      const s = createPolylineSampler(r.pts)
      const o = {}
      for (let k = 0; k <= 50; k++) {
        const t = k / 50
        const a = samplePolyline(r.pts, t)
        s.sample(t, o)
        expect(o.x).toBeCloseTo(a.x, 9)
        expect(o.z).toBeCloseTo(a.z, 9)
        expect(o.dirX).toBeCloseTo(a.dirX, 9)
        expect(o.dirZ).toBeCloseTo(a.dirZ, 9)
      }
    }
  })
})
