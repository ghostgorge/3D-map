/**
 * 栅格瓦片底图（可选，阶段 7 离线 / 内网部署）。
 *
 * 平台本身不依赖任何在线瓦片：三维底座、配置后台和移动端的二维图都由城市包的矢量数据画出（见 cities/<id>/）。
 * 客户要求叠加影像 / 电子地图时，把瓦片放到内网（nginx 静态目录或内网地图服务），配置：
 *
 *   VITE_TILE_URL      瓦片地址模板，如 /tiles/{z}/{x}/{y}.png 或 https://tile.intranet/{z}/{x}/{y}.jpg（{s} 可选，轮换 a/b/c）
 *   VITE_TILE_CRS      瓦片坐标系：gcj02（高德系，默认）| wgs84（天地图 / CGCS2000 / 自有测绘成果）
 *   VITE_TILE_ZOOM     可用层级范围，如 10-18（默认）
 *   VITE_TILE_OPACITY  透明度，默认 0.55（压在矢量图层下面当底图）
 *
 * 只支持标准 Web 墨卡托 XYZ 切片（Google / OSM 规则，y 从北往南）。TMS（y 反向）用 {-y}。
 * 区县范围很小，单张瓦片内按线性近似贴图，误差远小于 1 个像素。
 */
import { gcj02ToWgs84, wgs84ToGcj02 } from './coords.js'
import { METERS_PER_UNIT, lngLatToScene, sceneToLngLat } from './projection.js'

const env = import.meta.env ?? {}

export function tileConfig(e = env) {
  const [zMin, zMax] = String(e.VITE_TILE_ZOOM || '10-18').split('-').map(Number)
  return {
    url: e.VITE_TILE_URL || '',
    crs: (e.VITE_TILE_CRS || 'gcj02').toLowerCase() === 'wgs84' ? 'wgs84' : 'gcj02',
    zMin: zMin || 10,
    zMax: zMax || 18,
    opacity: Number(e.VITE_TILE_OPACITY) || 0.55,
  }
}

export const TILE_CONFIG = tileConfig()

const MAX_TILES = 64

/** 经纬度（瓦片坐标系下）→ 瓦片号（小数） */
function lngLatToTile(lng, lat, z) {
  const n = 2 ** z
  const r = (lat * Math.PI) / 180
  return [((lng + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n]
}
function tileToLngLat(x, y, z) {
  const n = 2 ** z
  const lng = (x / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI
  return [lng, lat]
}

/**
 * 当前视野需要的瓦片。
 *   view  { x, y, w, h }（场景坐标，y 即场景 z）
 *   px    视野的屏幕宽度（像素），用来选层级
 * 返回 [{ key, href, x, y, w, h }]（场景坐标的矩形），超过 64 张时降一级。
 */
export function tilesForView(view, px, cfg = TILE_CONFIG) {
  if (!cfg.url || !px) return []
  const toTileCrs = cfg.crs === 'wgs84' ? (p) => gcj02ToWgs84(...p) : (p) => p
  const fromTileCrs = cfg.crs === 'wgs84' ? (p) => wgs84ToGcj02(...p) : (p) => p

  const nw = toTileCrs(sceneToLngLat(view.x, view.y))
  const se = toTileCrs(sceneToLngLat(view.x + view.w, view.y + view.h))
  const lat = (nw[1] + se[1]) / 2
  // 每像素多少米 → 层级（256 像素瓦片，赤道 0 级 156543 米/像素）
  const mpp = (view.w * METERS_PER_UNIT) / px
  let z = Math.round(Math.log2((156543.034 * Math.cos((lat * Math.PI) / 180)) / mpp))
  z = Math.max(cfg.zMin, Math.min(cfg.zMax, z))

  for (; z >= cfg.zMin; z--) {
    const [x0, y0] = lngLatToTile(nw[0], nw[1], z).map(Math.floor)
    const [x1, y1] = lngLatToTile(se[0], se[1], z).map(Math.floor)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) continue
    const out = []
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        const a = lngLatToScene(...fromTileCrs(tileToLngLat(tx, ty, z)))
        const b = lngLatToScene(...fromTileCrs(tileToLngLat(tx + 1, ty + 1, z)))
        out.push({ key: `${z}/${tx}/${ty}`, href: tileHref(cfg.url, z, tx, ty), x: a[0], y: a[1], w: b[0] - a[0], h: b[1] - a[1] })
      }
    }
    return out
  }
  return []
}

export function tileHref(tpl, z, x, y) {
  return tpl
    .replace('{z}', z)
    .replace('{x}', x)
    .replace('{-y}', 2 ** z - 1 - y)
    .replace('{y}', y)
    .replace('{s}', 'abc'[(x + y) % 3])
}
