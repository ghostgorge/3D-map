/**
 * 数据源：OpenStreetMap（Overpass API）与高德 Web 服务（可选）。
 *
 * 只负责「取原始数据 + 整理成统一结构」，不做任何投影与取舍（那是 build.js 的事），
 * 这样原始响应可以缓存下来，之后离线反复重建、写成测试夹具。
 *
 * 统一结构里的经纬度：
 *   OSM 的是 WGS-84，标 crs: 'wgs84'；高德的是 GCJ-02，标 crs: 'gcj02'。build.js 统一转 GCJ-02。
 */
import { chainLines } from './geo.js'

// 按顺序尝试；OVERPASS_URL 可以填一个或逗号分隔的多个
export const OVERPASS_URLS = (process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter,https://overpass.kumi.systems/api/interpreter')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
export const AMAP_URL = 'https://restapi.amap.com'
const UA = '3d-city-platform/build-city (+https://www.openstreetmap.org/copyright)'

/* ------------------------------------------------------------------ *
 * Overpass 查询语句
 * ------------------------------------------------------------------ */
const q = (s) => String(s).replace(/["\\]/g, '\\$&')

/** 按名称找行政区边界（区县一般是 admin_level 6）。parent 用来消歧同名区县 */
export function boundaryQuery({ name, parent }) {
  const area = parent ? `area["boundary"="administrative"]["name"="${q(parent)}"]->.p;\n` : ''
  const scope = parent ? '(area.p)' : ''
  return `[out:json][timeout:90];
${area}rel${scope}["boundary"="administrative"]["name"="${q(name)}"]["admin_level"~"^(5|6|7)$"];
out geom;`
}

/** 包含某点的各级行政区（用来补全省、市名称） */
export function parentsQuery([lng, lat]) {
  return `[out:json][timeout:60];
is_in(${lat},${lng})->.a;
rel(pivot.a)["boundary"="administrative"]["admin_level"~"^(4|5|6)$"];
out tags;`
}

/** 范围内生成城市包需要的全部要素。bbox = [south, west, north, east]（WGS-84） */
export function featuresQuery(bbox) {
  const b = bbox.map((v) => v.toFixed(5)).join(',')
  return `[out:json][timeout:300][maxsize:536870912][bbox:${b}];
(
  way["natural"="water"];
  rel["natural"="water"];
  way["landuse"="reservoir"];
  way["waterway"~"^(river|canal)$"];
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"];
  way["landuse"~"^(residential|commercial|retail|industrial)$"];
  nwr["tourism"~"^(attraction|museum|theme_park|zoo)$"]["name"];
  nwr["historic"~"^(monument|memorial|castle|city_gate|temple|tower|archaeological_site|building)$"]["name"];
  nwr["leisure"="park"]["name"];
  nwr["amenity"~"^(townhall|hospital|university|college|bus_station)$"]["name"];
  nwr["railway"="station"]["name"];
  nwr["shop"="mall"]["name"];
  nwr["power"="substation"];
  node["place"~"^(suburb|town|quarter|township)$"]["name"];
);
out geom qt;`
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */
async function http(url, init = {}, { tries = 3, label = url } = {}) {
  let last
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, headers: { 'user-agent': UA, ...(init.headers ?? {}) } })
      if (res.status === 429 || res.status === 504) throw new Error(`HTTP ${res.status}（服务繁忙）`)
      const type = res.headers.get('content-type') ?? ''
      if (res.ok && !type.includes('json')) {
        // Overpass 出错时返回 200 + HTML（如数据库维护中），当作可重试错误
        const body = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
        throw new Error(`返回的不是 JSON：${(body.match(/Error:[^.]*/)?.[0] ?? body).slice(0, 200)}`)
      }
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300)
        const err = new Error(`HTTP ${res.status}：${body}`)
        err.fatal = res.status === 400 || res.status === 403
        throw err
      }
      return await res.json()
    } catch (e) {
      last = e
      if (e.fatal) break
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 4000 * (i + 1)))
    }
  }
  throw new Error(`${label} 请求失败：${last?.cause?.message ?? last?.message}`)
}

export async function overpass(query, label = 'Overpass') {
  const errs = []
  for (const url of OVERPASS_URLS) {
    try {
      return await http(url, { method: 'POST', body: new URLSearchParams({ data: query }) }, { label: `${label}（${new URL(url).host}）`, tries: 2 })
    } catch (e) {
      errs.push(e.message)
      console.log('  ⚠', e.message, '—— 换下一个 Overpass 节点')
    }
  }
  throw new Error(`所有 Overpass 节点都失败：\n    ${errs.join('\n    ')}`)
}

/* ------------------------------------------------------------------ *
 * OSM 元素 → 统一结构
 * ------------------------------------------------------------------ */
const ll = (g) => [g.lon, g.lat]

/** 关系的 outer / inner 成员拼成闭合环 */
function relationRings(rel) {
  const pick = (role) =>
    rel.members.filter((m) => m.type === 'way' && m.geometry && (m.role || 'outer') === role).map((m) => m.geometry.map(ll))
  const close = (lines) =>
    chainLines(lines).map((r) => (r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1] ? r.slice(0, -1) : r)).filter((r) => r.length >= 3)
  return { outer: close(pick('outer')), inner: close(pick('inner')) }
}

/**
 * Overpass 的 out geom 结果 → { polygons, lines, points }
 *   polygons: { id, tags, outer: [ring], inner: [ring] }   （闭合 way 与 multipolygon 关系）
 *   lines:    { id, tags, pts }                             （不闭合的 way）
 *   points:   { id, tags, at }                              （节点；面要素另给一个代表点）
 */
export function normalizeOsm(json) {
  const polygons = []
  const lines = []
  const points = []
  for (const el of json?.elements ?? []) {
    const tags = el.tags ?? {}
    const id = `${el.type[0]}${el.id}`
    if (el.type === 'node') {
      points.push({ id, tags, at: [el.lon, el.lat] })
    } else if (el.type === 'way' && el.geometry?.length >= 2) {
      const pts = el.geometry.map(ll)
      const closed = pts.length >= 4 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1]
      if (closed && !tags.highway && !tags.waterway) polygons.push({ id, tags, outer: [pts.slice(0, -1)], inner: [] })
      else lines.push({ id, tags, pts })
    } else if (el.type === 'relation' && el.members) {
      const { outer, inner } = relationRings(el)
      if (outer.length) polygons.push({ id, tags, outer, inner })
      const label = el.members.find((m) => m.type === 'node' && (m.role === 'admin_centre' || m.role === 'label'))
      if (label?.lat) points.push({ id: `${id}:label`, tags: { ...tags, _label: '1' }, at: [label.lon, label.lat] })
    }
  }
  // Overture 抽取的文件带 generator 字段：POI 来源要如实写进地标简介
  return { crs: 'wgs84', source: /overture/i.test(json?.generator ?? '') ? 'Overture Maps' : 'OpenStreetMap', polygons, lines, points }
}

/** 边界关系 → { name, tags, rings（outer，WGS-84）, center? } */
export function boundaryFromOsm(json, name) {
  const rels = (json?.elements ?? []).filter((e) => e.type === 'relation' && e.tags?.name === name)
  if (!rels.length) return null
  // 同名多个时取 admin_level 6（区县）优先，再取面积最大的
  rels.sort((a, b) => (a.tags.admin_level === '6' ? -1 : 0) - (b.tags.admin_level === '6' ? -1 : 0))
  const rel = rels[0]
  const { outer } = relationRings(rel)
  if (!outer.length) return null
  const label = rel.members.find((m) => m.type === 'node' && (m.role === 'admin_centre' || m.role === 'label'))
  return {
    crs: 'wgs84',
    name: rel.tags.name,
    tags: rel.tags,
    rings: outer,
    center: label?.lat ? [label.lon, label.lat] : null,
    streets: [],
  }
}

/** is_in 结果 → { province, city } */
export function parentsFromOsm(json) {
  const out = {}
  for (const e of json?.elements ?? []) {
    if (e.tags?.admin_level === '4') out.province = e.tags.name
    if (e.tags?.admin_level === '5') out.city = e.tags.name
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 高德 Web 服务（REST，需要「Web 服务」类型的 Key，与前端 JSAPI 的 Key 不是一种）
 * ------------------------------------------------------------------ */
function amapGet(path, params, key) {
  const u = new URL(path, AMAP_URL)
  for (const [k, v] of Object.entries({ ...params, key, output: 'JSON' })) u.searchParams.set(k, v)
  return http(u, {}, { label: `高德 ${path}` }).then((j) => {
    if (j.status !== '1') throw new Error(`高德 ${path}：${j.info}（${j.infocode}）`)
    return j
  })
}

export const amapDistrict = (adcode, key) => amapGet('/v3/config/district', { keywords: adcode, subdistrict: 1, extensions: 'all' }, key)
export const amapDistrictName = (adcode, key) => amapGet('/v3/config/district', { keywords: adcode, subdistrict: 0 }, key)

/** 高德 POI 分类码 → 平台地标类别 */
export const AMAP_TYPES = {
  110000: 'attraction', // 风景名胜
  140100: 'museum', // 博物馆
  130100: 'townhall', // 政府机关
  '090100': 'hospital', // 综合医院
  141201: 'university', // 高等院校
  '060101': 'mall', // 购物中心
  150200: 'station', // 火车站
  150700: 'bus_station', // 长途汽车站
}

export async function amapPois(adcode, key) {
  const out = []
  for (const [types, kind] of Object.entries(AMAP_TYPES)) {
    const j = await amapGet('/v3/place/text', { types, city: adcode, citylimit: 'true', offset: 20, page: 1, extensions: 'base' }, key)
    for (const p of j.pois ?? []) {
      if (!p.location) continue
      out.push({ name: p.name, kind, at: p.location.split(',').map(Number), typecode: p.typecode, address: typeof p.address === 'string' ? p.address : '' })
    }
    await new Promise((r) => setTimeout(r, 250)) // 高德 QPS 限制
  }
  return { crs: 'gcj02', pois: out }
}

const parseRings = (polyline) =>
  String(polyline || '')
    .split('|')
    .map((r) => r.split(';').map((p) => p.split(',').map(Number)))
    .filter((r) => r.length >= 3)

/** 行政区查询结果 → 与 boundaryFromOsm 同结构（GCJ-02） */
export function boundaryFromAmap(json) {
  const d = json?.districts?.[0]
  if (!d?.polyline) return null
  return {
    crs: 'gcj02',
    name: d.name,
    adcode: d.adcode,
    rings: parseRings(d.polyline),
    center: d.center ? d.center.split(',').map(Number) : null,
    streets: (d.districts ?? []).map((c) => ({ name: c.name, level: c.level, at: c.center.split(',').map(Number) })),
  }
}
