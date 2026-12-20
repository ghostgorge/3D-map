/**
 * 城市包加载与校验（阶段 6，格式见 docs/CITY-PACKAGE.md）。
 *
 * 一个城市包 = cities/<id>/ 下的两个文件：
 *   city.json      人工维护：名称、原点、片区、地标、镜头、演示数据……
 *   geometry.json  脚本生成（scripts/build-city.js），不手改：水系、岛屿、河道、路网、区界
 *
 * 选哪个城市：浏览器里看 VITE_CITY，Node（server/、脚本、测试）里看 CITY，默认 dongchangfu。
 * 平台代码只通过本模块认识城市，src/ 和 server/ 里不应再出现具体城市的数据。
 *
 * 本模块用顶层 await 读文件：
 *   Vite   import.meta.glob 懒加载，只把选中的城市打进首屏（其他城市是独立 chunk，不会被请求）
 *   Node   fs 直接读
 */

export const FORMAT = 1
export const DEFAULT_CITY = 'dongchangfu'

const ENV = import.meta.env ?? globalThis.process?.env ?? {}
export const CITY_ID = String(ENV.VITE_CITY || ENV.CITY || DEFAULT_CITY).trim()

const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/

/* ------------------------------------------------------------------ *
 * 校验：返回错误信息数组（空 = 合格）。只检查平台代码依赖的结构，不管内容好坏。
 * ------------------------------------------------------------------ */
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const isPt = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1])
const isLine = (pts, min = 2) => Array.isArray(pts) && pts.length >= min && pts.every(isPt)
const isStr = (v) => typeof v === 'string' && v.trim().length > 0
const isView = (v) => v && Array.isArray(v.pos) && v.pos.length === 3 && v.pos.every(isNum) && Array.isArray(v.target) && v.target.length === 3 && v.target.every(isNum)

const DISTRICT_STYLES = ['heritage', 'resort', 'cbd', 'commercial', 'campus', 'hub', 'industrial']
const LANDMARK_LAYERS = ['tourism', 'buildings', 'traffic', 'network']
const ROAD_CLASSES = ['ring', 'arterial', 'secondary', 'gate']

function uniqueIds(list, where, errs) {
  const seen = new Set()
  for (const x of list) {
    if (!isStr(x?.id)) errs.push(`${where}：缺少 id`)
    else if (seen.has(x.id)) errs.push(`${where}：id 重复「${x.id}」`)
    else seen.add(x.id)
  }
  return seen
}

export function validateCity(c) {
  const errs = []
  if (!c || typeof c !== 'object') return ['city.json 不是对象']
  if (c.format !== FORMAT) errs.push(`city.json format 应为 ${FORMAT}`)
  if (!ID_RE.test(c.id ?? '')) errs.push('id 只能是小写字母、数字和连字符（2–40 位）')
  for (const k of ['name', 'city']) if (!isStr(c[k])) errs.push(`缺少 ${k}`)
  if (c.adcode !== undefined && !/^\d{6}$/.test(String(c.adcode))) errs.push('adcode 应为 6 位数字')
  for (const k of ['title', 'short']) if (!isStr(c.brand?.[k])) errs.push(`缺少 brand.${k}`)
  if (!isNum(c.origin?.lng) || !isNum(c.origin?.lat) || Math.abs(c.origin.lng) > 180 || Math.abs(c.origin.lat) > 90) errs.push('origin 应为 { lng, lat }（GCJ-02）')
  if (!isNum(c.metersPerUnit) || c.metersPerUnit <= 0) errs.push('metersPerUnit 应为正数')
  if (!isNum(c.extent) || c.extent < 20 || c.extent > 2000) errs.push('extent 应在 20–2000 之间')
  if (!isView(c.camera?.home)) errs.push('camera.home 应为 { pos: [x,y,z], target: [x,y,z] }')
  if (!isView(c.camera?.overview)) errs.push('camera.overview 应为 { pos: [x,y,z], target: [x,y,z] }')

  if (!Array.isArray(c.districts) || !c.districts.length) errs.push('districts 至少要有一个片区')
  else {
    uniqueIds(c.districts, 'districts', errs)
    for (const d of c.districts) {
      const w = `片区 ${d.id}`
      if (!isStr(d.name) || !isStr(d.short)) errs.push(`${w}：缺少 name / short`)
      const b = d.bounds
      if (!b || ![b.minX, b.maxX, b.minZ, b.maxZ].every(isNum) || b.minX >= b.maxX || b.minZ >= b.maxZ) errs.push(`${w}：bounds 不合法`)
      if (!isPt(d.center)) errs.push(`${w}：center 应为 [x, z]`)
      if (!isView(d.focus)) errs.push(`${w}：focus 应为 { pos, target }`)
      if (!DISTRICT_STYLES.includes(d.style)) errs.push(`${w}：style 只能是 ${DISTRICT_STYLES.join(' / ')}`)
      if (!Array.isArray(d.heightRange) || d.heightRange.length !== 2 || !d.heightRange.every(isNum)) errs.push(`${w}：heightRange 应为 [低, 高]`)
      if (!isNum(d.density) || d.density < 0 || d.density > 1) errs.push(`${w}：density 应在 0–1`)
      if (!/^#[0-9a-f]{6}$/i.test(d.color ?? '')) errs.push(`${w}：color 应为 #rrggbb`)
    }
  }

  if (!Array.isArray(c.landmarks)) errs.push('landmarks 应为数组')
  else {
    uniqueIds(c.landmarks, 'landmarks', errs)
    for (const l of c.landmarks) {
      if (!isStr(l.name)) errs.push(`地标 ${l.id}：缺少 name`)
      if (!isPt(l.pos)) errs.push(`地标 ${l.id}：pos 应为 [x, z]`)
      else if (Math.abs(l.pos[0]) > c.extent * 1.5 || Math.abs(l.pos[1]) > c.extent * 1.5) errs.push(`地标 ${l.id}：pos 超出场景范围`)
      if (!LANDMARK_LAYERS.includes(l.layer)) errs.push(`地标 ${l.id}：layer 只能是 ${LANDMARK_LAYERS.join(' / ')}`)
      if (!isNum(l.height)) errs.push(`地标 ${l.id}：缺少 height`)
    }
    if (c.landmarks.filter((l) => l.hero).length > 1) errs.push('最多一个地标可以标记 hero')
  }

  if (!Array.isArray(c.urbanBlobs) || !c.urbanBlobs.length) errs.push('urbanBlobs 至少要有一个建成区组团')
  else for (const b of c.urbanBlobs) if (![b.x, b.z, b.rx, b.rz, b.w].every(isNum) || b.rx <= 0 || b.rz <= 0) errs.push(`建成区组团 ${b.name ?? ''}：x / z / rx / rz / w 应为数字`)

  for (const r of c.extraRoads ?? []) if (!isLine(r.pts) || !ROAD_CLASSES.includes(r.cls)) errs.push(`extraRoads ${r.id}：pts 或 cls 不合法`)
  return errs
}

export function validateGeometry(g, city) {
  const errs = []
  if (!g || typeof g !== 'object') return ['geometry.json 不是对象']
  if (g.format !== FORMAT) errs.push(`geometry.json format 应为 ${FORMAT}`)
  const w = g.water ?? {}
  const islands = uniqueIds(w.islands ?? [], 'water.islands', errs)
  for (const i of w.islands ?? []) if (!isLine(i.ring, 3)) errs.push(`岛屿 ${i.id}：ring 至少 3 个点`)
  uniqueIds(w.areas ?? [], 'water.areas', errs)
  for (const a of w.areas ?? []) {
    if (!isLine(a.ring, 3)) errs.push(`水面 ${a.id}：ring 至少 3 个点`)
    for (const id of a.islands ?? []) if (!islands.has(id)) errs.push(`水面 ${a.id}：引用了不存在的岛屿 ${id}`)
  }
  uniqueIds(w.rivers ?? [], 'water.rivers', errs)
  for (const r of w.rivers ?? []) {
    if (!isLine(r.pts)) errs.push(`河道 ${r.id}：pts 至少 2 个点`)
    if (!isNum(r.width) || r.width <= 0) errs.push(`河道 ${r.id}：width 应为正数`)
  }
  if (!Array.isArray(g.roads) || !g.roads.length) errs.push('roads 至少要有一条道路')
  else {
    uniqueIds(g.roads, 'roads', errs)
    for (const r of g.roads) {
      if (!isLine(r.pts)) errs.push(`道路 ${r.id}：pts 至少 2 个点`)
      if (!ROAD_CLASSES.includes(r.cls)) errs.push(`道路 ${r.id}：cls 只能是 ${ROAD_CLASSES.join(' / ')}`)
      if (!isNum(r.w)) errs.push(`道路 ${r.id}：缺少 w`)
    }
  }
  for (const ring of g.boundary ?? []) if (!isLine(ring, 3)) errs.push('boundary 的每个环至少 3 个点')
  // 与 city.json 的交叉引用
  const art = city?.art?.ancientCity
  if (art && !islands.has(art.island)) errs.push(`art.ancientCity.island 引用了不存在的岛屿 ${art.island}`)
  for (const d of city?.districts ?? []) if (d.exclusiveArea && !islands.has(d.exclusiveArea)) errs.push(`片区 ${d.id}：exclusiveArea 引用了不存在的岛屿 ${d.exclusiveArea}`)
  return errs
}

export class CityPackageError extends Error {}

/** 校验并补默认值。不合格时抛 CityPackageError，列出全部问题 */
export function preparePackage(id, city, geometry) {
  const errs = [...validateCity(city).map((e) => `city.json：${e}`), ...validateGeometry(geometry, city).map((e) => `geometry.json：${e}`)]
  if (city?.id && city.id !== id) errs.push(`city.json 的 id（${city.id}）与目录名（${id}）不一致`)
  if (errs.length) throw new CityPackageError(`城市包 ${id} 不合格：\n  - ${errs.join('\n  - ')}`)
  geometry.water = { areas: [], islands: [], rivers: [], ...geometry.water }
  city.extraRoads ??= []
  city.art ??= {}
  city.layerText ??= {}
  city.demo = { energyNodes: [], envStations: [], flylines: [], odFlows: [], events: [], ...city.demo }
  return { city, geometry }
}

/* ------------------------------------------------------------------ *
 * 读取
 * ------------------------------------------------------------------ */
async function loadVite(id) {
  // 路径相对本文件；只有被选中的城市会被请求
  const files = import.meta.glob('../../cities/*/{city,geometry}.json', { import: 'default' })
  const c = files[`../../cities/${id}/city.json`]
  const g = files[`../../cities/${id}/geometry.json`]
  if (!c || !g) throw new CityPackageError(`找不到城市包 cities/${id}/（VITE_CITY=${id}）`)
  return [await c(), await g()]
}

async function loadNode(id) {
  const fsName = 'node:fs'
  const urlName = 'node:url'
  const { readFileSync, existsSync } = await import(/* @vite-ignore */ fsName)
  const { fileURLToPath } = await import(/* @vite-ignore */ urlName)
  const dir = fileURLToPath(new URL(`../../cities/${id}/`, import.meta.url))
  if (!existsSync(dir)) throw new CityPackageError(`找不到城市包 ${dir}（CITY=${id}）`)
  return [JSON.parse(readFileSync(dir + 'city.json', 'utf8')), JSON.parse(readFileSync(dir + 'geometry.json', 'utf8'))]
}

if (!ID_RE.test(CITY_ID)) throw new CityPackageError(`城市 id 不合法：${CITY_ID}`)
const [rawCity, rawGeometry] = import.meta.env ? await loadVite(CITY_ID) : await loadNode(CITY_ID)
const pkg = preparePackage(CITY_ID, rawCity, rawGeometry)

/** 当前城市（city.json） */
export const CITY_PKG = pkg.city
/** 当前城市的地理骨架（geometry.json） */
export const CITY_GEO = pkg.geometry
