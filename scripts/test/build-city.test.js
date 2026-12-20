import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { buildCity } from '../city-builder/build.js'
import { stableStringify } from '../city-builder/format.js'
import { chainLines, clipPolyline, makeProjection, simplify, simplifyRing, wgs84ToGcj02 } from '../city-builder/geo.js'
import { boundaryFromAmap, boundaryFromOsm, boundaryQuery, featuresQuery, normalizeOsm, parentsFromOsm } from '../city-builder/sources.js'
import { validateCity, validateGeometry } from '../../src/data/cityFormat.js'
import { lngLatToScene } from '../../src/gis/projection.js'
import { exampleBoundaryOsm, exampleCountyOsm } from './fixture.js'

const META = { id: 'example', adcode: '999999', name: '示例区', city: '示例市', province: '示例省' }
const build = (extra = {}) =>
  buildCity({ boundary: boundaryFromOsm(exampleBoundaryOsm(), '示例区'), osm: normalizeOsm(exampleCountyOsm()), meta: META, options: { generatedAt: '2026-01-01' }, ...extra })

describe('几何工具', () => {
  test('WGS-84 → GCJ-02：国内有几百米偏移，国外不偏', () => {
    const [lng, lat] = wgs84ToGcj02(116.397, 39.909) // 北京天安门附近
    assert.ok(Math.abs(lng - 116.397) > 0.004 && Math.abs(lng - 116.397) < 0.008)
    assert.ok(Math.abs(lat - 39.909) > 0.0005 && Math.abs(lat - 39.909) < 0.003)
    assert.deepEqual(wgs84ToGcj02(2.35, 48.85), [2.35, 48.85])
  })

  test('投影与平台 src/gis/projection.js 的公式一致', () => {
    // 平台默认原点是东昌府区光岳楼
    const pj = makeProjection({ lng: 115.969858, lat: 36.444224 }, 50)
    for (const p of [[115.98, 36.45], [115.9, 36.5], [116.1, 36.3]]) {
      const [x, z] = pj.toScene(p)
      const [px, pz] = lngLatToScene(p[0], p[1])
      assert.ok(Math.abs(x - px) < 0.01 && Math.abs(z - pz) < 0.01, `${p}: ${x},${z} vs ${px},${pz}`)
    }
  })

  test('抽稀 / 环抽稀 / 串链 / 裁剪', () => {
    assert.deepEqual(simplify([[0, 0], [1, 0.01], [2, 0], [3, 5]], 0.1), [[0, 0], [2, 0], [3, 5]])
    const sq = [[0, 0], [5, 0], [10, 0], [10, 10], [0, 10], [0, 0]]
    assert.equal(simplifyRing(sq, 0.1).length, 4)
    const ch = chainLines([[[2, 0], [3, 0]], [[0, 0], [1, 0]], [[2, 0], [1, 0]]])
    assert.deepEqual(ch, [[[0, 0], [1, 0], [2, 0], [3, 0]]])
    const parts = clipPolyline([[-20, 0], [0, 0], [20, 0], [20, 5], [-20, 5]], 10)
    assert.equal(parts.length, 2)
    assert.deepEqual(parts[0][0], [-10, 0])
    assert.deepEqual(parts[0].at(-1), [10, 0])
  })

  test('diff 友好的 JSON：折线一行一条，可以原样解析回来', () => {
    const v = { roads: [{ id: 'a', pts: [[1, 2], [3, 4]] }], m: { label: 'x', value: 1 } }
    const s = stableStringify(v)
    assert.deepEqual(JSON.parse(s), v)
    assert.match(s, /"pts": \[\[1,2\],\[3,4\]\]/)
  })
})

describe('数据源解析', () => {
  test('查询语句', () => {
    assert.match(boundaryQuery({ name: '西湖区', parent: '杭州市' }), /area\["boundary"="administrative"\]\["name"="杭州市"\]/)
    assert.match(featuresQuery([36, 115, 37, 116]), /\[bbox:36\.00000,115\.00000,37\.00000,116\.00000\]/)
    assert.match(boundaryQuery({ name: 'a"b' }), /a\\"b/)
  })

  test('OSM：闭合 way 是面，multipolygon 关系拼环，关系的 label 节点成为点', () => {
    const o = normalizeOsm(exampleCountyOsm())
    const lake = o.polygons.find((p) => p.tags.name === '示例湖')
    assert.equal(lake.outer.length, 1)
    assert.equal(lake.outer[0].length, 6)
    assert.equal(lake.inner.length, 1)
    assert.ok(o.lines.some((l) => l.tags.highway === 'trunk'), '闭合的外环道路仍然是线')
    const b = boundaryFromOsm(exampleBoundaryOsm(), '示例区')
    assert.equal(b.rings.length, 1)
    assert.deepEqual(b.center, [116, 36.4])
    assert.equal(boundaryFromOsm(exampleBoundaryOsm(), '不存在'), null)
    assert.deepEqual(parentsFromOsm({ elements: [{ tags: { admin_level: '4', name: '山东省' } }, { tags: { admin_level: '5', name: '聊城市' } }] }), { province: '山东省', city: '聊城市' })
  })

  test('高德行政区：多环 polyline 与街道', () => {
    const b = boundaryFromAmap({
      districts: [{ name: '示例区', adcode: '999999', center: '116,36.4', polyline: '116,36;116.1,36;116.1,36.1|117,36;117.1,36;117.1,36.1', districts: [{ name: '城关街道', level: 'street', center: '116.05,36.05' }] }],
    })
    assert.equal(b.crs, 'gcj02')
    assert.equal(b.rings.length, 2)
    assert.deepEqual(b.streets[0].at, [116.05, 36.05])
  })
})

describe('生成城市包', () => {
  const { city, geometry, report } = build()

  test('产物通过平台的格式校验', () => {
    assert.deepEqual(validateCity(city), [])
    assert.deepEqual(validateGeometry(geometry, city), [])
    assert.equal(report.warnings.length, 0, report.warnings.join('；'))
  })

  test('同样的输入得到逐字节相同的输出', () => {
    const again = build()
    assert.equal(stableStringify(again.city), stableStringify(city))
    assert.equal(stableStringify(again.geometry), stableStringify(geometry))
  })

  test('原点取主城区里最有代表性的景点，并标为 hero', () => {
    const hero = city.landmarks.filter((l) => l.hero)
    assert.equal(hero.length, 1)
    assert.equal(hero[0].name, '示例古塔')
    assert.equal(hero[0].id, 'example-pagoda')
    assert.deepEqual(hero[0].pos, [0, 0])
    const [glng, glat] = wgs84ToGcj02(115.995, 36.402)
    assert.ok(Math.abs(city.origin.lng - glng) < 1e-6 && Math.abs(city.origin.lat - glat) < 1e-6, '原点是 GCJ-02')
  })

  test('水系：湖带岛，小池塘被忽略；两段河道串成一条', () => {
    const { areas, islands, rivers } = geometry.water
    assert.equal(areas.length, 1)
    assert.equal(areas[0].name, '示例湖')
    assert.equal(areas[0].islands.length, 1)
    assert.ok(islands.find((i) => i.id === areas[0].islands[0]))
    assert.equal(rivers.length, 1)
    assert.equal(rivers[0].name, '示例河')
  })

  test('路网：分级、双向分幅去重、支路不入库、范围外裁掉', () => {
    const names = geometry.roads.map((r) => r.name)
    assert.equal(names.filter((n) => n === '人民路').length, 1)
    assert.ok(!names.some((n) => n.startsWith('支路')))
    assert.equal(geometry.roads.find((r) => r.name === '环城快速路').cls, 'ring')
    assert.equal(geometry.roads.find((r) => r.name === '文化路').cls, 'secondary')
    const E = city.extent * 1.05 + 0.01
    for (const r of geometry.roads) for (const [x, z] of r.pts) assert.ok(Math.abs(x) <= E && Math.abs(z) <= E)
  })

  test('片区：覆盖主城区，风格有区分，归属顺序小片区在前', () => {
    assert.ok(city.districts.length >= 3)
    const styles = new Set(city.districts.map((d) => d.style))
    assert.ok(styles.has('commercial'), [...styles].join())
    assert.ok(styles.has('industrial'), [...styles].join())
    const sizes = city.districts.map((d) => Number.parseFloat(d.area))
    assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b))
    assert.ok(city.districts.some((d) => d.name.startsWith('城关') || d.name.startsWith('东城')), city.districts.map((d) => d.name).join())
  })

  test('地标：各类别都有，演示节点不参与高德校准', () => {
    const layers = new Set(city.landmarks.map((l) => l.layer))
    for (const l of ['tourism', 'buildings', 'traffic', 'network']) assert.ok(layers.has(l), l)
    assert.ok(city.landmarks.find((l) => l.name === '示例站').amapQuery)
    assert.equal(city.landmarks.find((l) => l.id === 'datacenter').amapQuery, undefined)
  })

  test('演示数据用真实名称合成；只收 35kV 以上变电站', () => {
    assert.equal(city.demo.events.length, 16)
    assert.ok(city.demo.events.some((e) => /人民路|建设路|文化路|光明街/.test(e.text)))
    assert.ok(city.demo.energyNodes.some((e) => e.name === '示例 220kV 变电站' && e.cap === '220 kV'))
    assert.equal(city.demo.envStations.length, city.districts.length)
    assert.ok(city.layerText.terrain.includes('示例湖'))
    assert.equal(city.brand.short, '示例 · 示例区')
  })

  test('手工指定原点时以它为准', () => {
    const r = build({ options: { origin: { lng: 116.0, lat: 36.4 } } })
    assert.deepEqual(r.city.origin, { lng: 116, lat: 36.4 })
    assert.deepEqual(validateGeometry(r.geometry, r.city), [])
  })

  test('没有建成区时给出明确错误', () => {
    assert.throws(
      () => buildCity({ boundary: boundaryFromOsm(exampleBoundaryOsm(), '示例区'), osm: { crs: 'wgs84', polygons: [], lines: [], points: [] }, meta: META }),
      /没有识别出建成区/,
    )
  })
})
