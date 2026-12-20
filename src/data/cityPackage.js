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

import { FORMAT, ID_RE, validateCity, validateGeometry } from './cityFormat.js'

export { FORMAT, validateCity, validateGeometry }
export const DEFAULT_CITY = 'dongchangfu'

const ENV = import.meta.env ?? globalThis.process?.env ?? {}
export const CITY_ID = String(ENV.VITE_CITY || ENV.CITY || DEFAULT_CITY).trim()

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
  city.demo = { metrics: {}, energyNodes: [], envStations: [], flylines: [], odFlows: [], events: [], ...city.demo }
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
