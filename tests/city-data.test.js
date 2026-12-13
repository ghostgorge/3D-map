import { describe, expect, it } from 'vitest'
import {
  CITY,
  DISTRICTS,
  DISTRICT_MAP,
  LANDMARKS,
  LAYERS,
  LAYER_GROUPS,
  ROADS,
  generateBuildings,
  buildingTotal,
  inLake,
  inAncientCity,
  mulberry32,
} from '@/data/city.js'

const ids = (arr) => arr.map((x) => x.id)
const unique = (arr) => new Set(arr).size === arr.length

describe('mulberry32', () => {
  it('同种子序列完全一致、值域 [0,1)', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    for (let i = 0; i < 1000; i++) {
      const v = a()
      expect(v).toBe(b())
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }
  })
})

describe('静态数据完整性', () => {
  it('各类 id 唯一', () => {
    expect(unique(ids(DISTRICTS))).toBe(true)
    expect(unique(ids(LANDMARKS))).toBe(true)
    expect(unique(ids(LAYERS))).toBe(true)
    expect(unique(ids(ROADS))).toBe(true)
  })

  it('图层都属于已定义的分组', () => {
    const groups = new Set(ids(LAYER_GROUPS))
    for (const l of LAYERS) expect(groups, l.id).toContain(l.group)
  })

  it('地标引用的片区与图层都存在', () => {
    const layers = new Set(ids(LAYERS))
    for (const lm of LANDMARKS) {
      if (lm.district) expect(DISTRICT_MAP, lm.id).toHaveProperty(lm.district)
      if (lm.layer) expect(layers, lm.id).toContain(lm.layer)
    }
  })

  it('片区包围盒合法，且有相机聚焦参数', () => {
    for (const d of DISTRICTS) {
      expect(d.bounds.minX, d.id).toBeLessThan(d.bounds.maxX)
      expect(d.bounds.minZ, d.id).toBeLessThan(d.bounds.maxZ)
      expect(d.focus?.pos, d.id).toHaveLength(3)
      expect(d.focus?.target, d.id).toHaveLength(3)
    }
  })

  it('道路至少两个点', () => {
    for (const r of ROADS) expect(r.pts.length, r.id).toBeGreaterThanOrEqual(2)
  })
})

describe('generateBuildings', () => {
  const groups = generateBuildings()
  const all = Object.values(groups).flat()

  it('结果被缓存（场景与侧栏共用同一份）', () => {
    expect(generateBuildings()).toBe(groups)
  })

  it('数量稳定 —— 改了生成参数会让这里失败，确认无误后再更新快照', () => {
    expect(buildingTotal()).toBe(all.length)
    expect(all.length).toMatchInlineSnapshot(`17765`)
  })

  it('每栋楼落在所属片区内、场景范围内、不在湖面上', () => {
    for (const [id, items] of Object.entries(groups)) {
      const b = DISTRICT_MAP[id].bounds
      for (const it of items) {
        // 生成时有 ±0.275 步长的抖动
        expect(it.x).toBeGreaterThanOrEqual(b.minX - 1)
        expect(it.x).toBeLessThanOrEqual(b.maxX + 1)
        expect(it.z).toBeGreaterThanOrEqual(b.minZ - 1)
        expect(it.z).toBeLessThanOrEqual(b.maxZ + 1)
        expect(Math.abs(it.x)).toBeLessThanOrEqual(CITY.extent)
        expect(Math.abs(it.z)).toBeLessThanOrEqual(CITY.extent)
        expect(inLake(it.x, it.z)).toBe(false)
      }
    }
  })

  it('古城片区的楼都在古城岛上，其余片区都不在', () => {
    for (const [id, items] of Object.entries(groups)) {
      for (const it of items) expect(inAncientCity(it.x, it.z)).toBe(id === 'ancient')
    }
  })

  it('属性取值合理', () => {
    for (const b of all) {
      expect(b.h).toBeGreaterThan(0)
      expect(b.floors).toBeGreaterThanOrEqual(1)
      expect(b.occupancy).toBeGreaterThanOrEqual(55)
      expect(b.occupancy).toBeLessThanOrEqual(99)
      expect(typeof b.use).toBe('string')
    }
  })
})
