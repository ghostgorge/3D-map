/**
 * 坐标系转换（浏览器、Node 共用，无依赖）。
 *
 * 平台统一用高德 GCJ-02（见 projection.js）。需要转换的只有两处：
 *   - 城市包生成器读 OpenStreetMap / Overture（WGS-84）
 *   - 移动端巡查用 navigator.geolocation 定位（WGS-84）
 *
 * WGS-84 → GCJ-02 为公开的标准近似算法，误差在 1 米量级；中国境外不偏移。
 */
const DEG = Math.PI / 180
const A = 6378245.0
const EE = 0.00669342162296594323

function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}
function tLat(x, y) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3
  r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3
  r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3
  return r
}
function tLng(x, y) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3
  r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3
  r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3
  return r
}
export function wgs84ToGcj02(lng, lat) {
  if (outOfChina(lng, lat)) return [lng, lat]
  let dLat = tLat(lng - 105, lat - 35)
  let dLng = tLng(lng - 105, lat - 35)
  const radLat = lat * DEG
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI)
  dLng = (dLng * 180) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI)
  return [lng + dLng, lat + dLat]
}

/** GCJ-02 → WGS-84（迭代反算，误差 < 0.1 米）。叠加 WGS-84 / CGCS2000 瓦片（如天地图）时用 */
export function gcj02ToWgs84(lng, lat) {
  let [x, y] = [lng, lat]
  for (let i = 0; i < 3; i++) {
    const [gx, gy] = wgs84ToGcj02(x, y)
    x += lng - gx
    y += lat - gy
  }
  return [x, y]
}
