/** 阶段 7：坐标转换与离线瓦片底图的选片计算 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { gcj02ToWgs84, wgs84ToGcj02 } from '../../src/gis/coords.js'
import { tileConfig, tileHref, tilesForView } from '../../src/gis/tiles.js'

test('GCJ-02 ↔ WGS-84 往返误差 < 0.1 米', () => {
  const [lng, lat] = [115.9795, 36.4535]
  const g = wgs84ToGcj02(lng, lat)
  assert.ok(Math.hypot(g[0] - lng, g[1] - lat) > 1e-4, '国内有几百米偏移')
  const w = gcj02ToWgs84(...g)
  assert.ok(Math.hypot((w[0] - lng) * 89_000, (w[1] - lat) * 111_000) < 0.1)
  assert.deepEqual(wgs84ToGcj02(2.35, 48.85), [2.35, 48.85], '境外不偏移')
})

test('瓦片：未配置时不出图；按视野选层级、张数有上限', () => {
  assert.deepEqual(tilesForView({ x: -20, y: -20, w: 40, h: 40 }, 400), [])
  const cfg = tileConfig({ VITE_TILE_URL: '/tiles/{z}/{x}/{y}.png', VITE_TILE_ZOOM: '10-18' })
  const tiles = tilesForView({ x: -20, y: -20, w: 40, h: 40 }, 400, cfg)
  assert.ok(tiles.length > 0 && tiles.length <= 64)
  const z = +tiles[0].key.split('/')[0]
  // 40 单位 × 50 米 / 400 像素 = 5 米/像素 ≈ 15 级
  assert.ok(z >= 14 && z <= 16, `z=${z}`)
  // 瓦片要盖住视野
  const minX = Math.min(...tiles.map((t) => t.x))
  const maxX = Math.max(...tiles.map((t) => t.x + t.w))
  assert.ok(minX <= -20 && maxX >= 20)
  // 很大的视野自动降级，不会一次请求上千张
  assert.ok(tilesForView({ x: -400, y: -400, w: 800, h: 800 }, 4000, cfg).length <= 64)
  // wgs84 瓦片会整体偏移几百米（换算到 GCJ-02 场景坐标）
  const w = tilesForView({ x: -20, y: -20, w: 40, h: 40 }, 400, { ...cfg, crs: 'wgs84' })
  assert.notEqual(w[0].x, tiles.find((t) => t.key === w[0].key)?.x)
})

test('瓦片地址模板', () => {
  assert.equal(tileHref('/t/{z}/{x}/{y}.png', 3, 4, 5), '/t/3/4/5.png')
  assert.equal(tileHref('/t/{z}/{x}/{-y}.png', 3, 4, 5), '/t/3/4/2.png')
  assert.equal(tileHref('https://{s}.x/{z}', 1, 0, 1), 'https://b.x/1')
})
