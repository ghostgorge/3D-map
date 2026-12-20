/**
 * 高德地图 JSAPI 2.0 接入层
 *
 * 只用它取数据（行政区划边界、POI），不创建 Map 实例 ——
 * 渲染仍然全部走 Three.js，避免和 TresJS 抢 WebGL 上下文。
 *
 * 凭据来自 .env，见 .env.example。没有配置 Key 时所有方法返回 null，
 * 上层会自动退回内置的程序化布局，页面照常可用。
 *
 * 安全密钥的两种模式：
 *   代理模式（默认，推荐）：前端只有 Key，安全密钥放在后端 AMAP_SECURITY_CODE，
 *     JSAPI 的请求经 /_AMapService 由后端附加密钥后转发（见 server/src/amapProxy.js）。
 *     需要后端运行且已登录；纯 mock 模式下没有后端，GIS 图层会退回内置布局。
 *   明文模式（仅本地调试）：设置了 VITE_AMAP_SECURITY_CODE 时沿用旧方式，密钥随前端代码下发。
 */

import { CITY_PKG } from '@/data/city.js'

const KEY = import.meta.env.VITE_AMAP_KEY?.trim() || ''
const SECURITY_CODE = import.meta.env.VITE_AMAP_SECURITY_CODE?.trim() || ''
// 行政区 adcode 默认取城市包，VITE_AMAP_ADCODE 只用于临时调试
export const ADCODE = import.meta.env.VITE_AMAP_ADCODE?.trim() || CITY_PKG.adcode

export const hasAmapKey = () => KEY.length > 0

const JSAPI_VERSION = '2.0'
// 政务内网 / 私有化部署的高德 JSAPI 地址（阶段 7）；不设置时用公网 webapi.amap.com。
// 内网没有高德服务时保持 VITE_AMAP_KEY 为空即可，平台用城市包数据，不会去请求外网
const JSAPI_URL = import.meta.env.VITE_AMAP_JSAPI_URL?.trim() || 'https://webapi.amap.com/maps'
const PLUGINS = ['AMap.DistrictSearch', 'AMap.PlaceSearch']

let loadPromise = null

/**
 * 动态加载 JSAPI。安全密钥必须在脚本标签之前挂到 window._AMapSecurityConfig 上。
 * @returns {Promise<object|null>} window.AMap，失败或未配置 Key 时为 null
 */
export function loadAmap() {
  if (!hasAmapKey()) return Promise.resolve(null)
  if (loadPromise) return loadPromise

  loadPromise = new Promise((resolve) => {
    if (window.AMap) return resolve(window.AMap)

    // JSAPI 2.0 要求安全配置在脚本加载前就位
    if (SECURITY_CODE) {
      console.warn('[GIS] 正在使用明文安全密钥（VITE_AMAP_SECURITY_CODE），任何访问者都能读到。正式环境请改用后端代理，见 docs/API.md')
      window._AMapSecurityConfig = { securityJsCode: SECURITY_CODE }
    } else {
      window._AMapSecurityConfig = { serviceHost: `${location.origin}/_AMapService` }
    }

    const script = document.createElement('script')
    script.type = 'text/javascript'
    script.async = true
    script.src =
      `${JSAPI_URL}?v=${JSAPI_VERSION}` +
      `&key=${encodeURIComponent(KEY)}` +
      `&plugin=${PLUGINS.join(',')}`

    script.onload = () => resolve(window.AMap ?? null)
    script.onerror = () => {
      console.warn('[GIS] 高德 JSAPI 加载失败，回退到内置程序化布局')
      resolve(null)
    }

    // 网络异常时不要让界面一直卡在"接入中"
    setTimeout(() => resolve(window.AMap ?? null), 12000)

    document.head.appendChild(script)
  })

  return loadPromise
}

/** 把插件的回调式 API 包成 Promise */
function promisify(fn) {
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => {
      if (!settled) {
        settled = true
        resolve(v)
      }
    }
    setTimeout(() => done(null), 15000)
    try {
      fn(done)
    } catch (e) {
      console.warn('[GIS] 请求异常', e)
      done(null)
    }
  })
}

const toLngLat = (p) => (p ? [p.lng ?? p.getLng?.(), p.lat ?? p.getLat?.()] : null)

/**
 * 查询行政区划：区级真实边界 + 下辖街道/镇的真实中心点。
 *
 * ⚠️ 关于街道边界的说明
 * 高德 DistrictSearch 在 street 级别**不返回 boundaries**（实测 rings = 0），
 * 而且所有下级的 adcode 都继承父级的 371502，没法按 adcode 逐个再查。
 * 所以这里只取官方确实提供的两样东西：区界多边形 + 街道中心点。
 * 街道的势力范围由上层用泰森多边形近似，并在界面上明确标注为"近似"，
 * 不把推算结果冒充成官方边界。
 */
export async function fetchDistrict(adcode = ADCODE) {
  const AMap = await loadAmap()
  if (!AMap) return null

  const search = new AMap.DistrictSearch({
    level: 'district',
    subdistrict: 1, // 带出下一级（街道/镇）
    extensions: 'all', // 带 boundaries
  })

  const result = await promisify((done) => {
    search.search(adcode, (status, res) => {
      done(status === 'complete' && res?.districtList?.length ? res : null)
    })
  })
  if (!result) return null

  const root = result.districtList[0]

  return {
    adcode: String(root.adcode),
    name: root.name,
    center: toLngLat(root.center),
    boundaries: (root.boundaries ?? []).map((b) => b.map(toLngLat)),
    children: (root.districtList ?? [])
      .filter((s) => s.center)
      .map((s) => ({
        name: s.name,
        level: s.level,
        center: toLngLat(s.center),
      })),
  }
}

/**
 * 按关键字在指定行政区内检索 POI。
 * @param {string} keyword
 * @param {number} pageSize
 */
export async function fetchPlaces(keyword, pageSize = 20) {
  const AMap = await loadAmap()
  if (!AMap) return null

  const search = new AMap.PlaceSearch({
    city: ADCODE,
    citylimit: true,
    pageSize,
    pageIndex: 1,
    extensions: 'base',
  })

  const res = await promisify((done) => {
    search.search(keyword, (status, result) => {
      done(status === 'complete' && result?.poiList?.pois ? result.poiList.pois : null)
    })
  })
  if (!res) return null

  return res.map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    address: p.address,
    lngLat: [p.location.lng ?? p.location.getLng(), p.location.lat ?? p.location.getLat()],
  }))
}
