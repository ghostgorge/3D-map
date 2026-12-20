/**
 * 移动端巡查：拍照压缩、定位（浏览器 API 的薄封装）。
 */
import { wgs84ToGcj02 } from '@/gis/coords.js'

/**
 * 读取照片并压缩：长边缩到 maxSide，转 JPEG；右下角压上时间、人员、坐标水印（防止拿旧照片充数）。
 * 返回 data URL。HEIC 等浏览器解不了的格式会抛错。
 */
export async function compressPhoto(file, { maxSide = 1600, quality = 0.72, stamp = [] } = {}) {
  const img = await decode(file)
  const k = Math.min(1, maxSide / Math.max(img.width, img.height))
  const w = Math.round(img.width * k)
  const h = Math.round(img.height * k)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)
  img.close?.()

  const lines = stamp.filter(Boolean)
  if (lines.length) {
    const fs = Math.max(14, Math.round(w / 42))
    ctx.font = `${fs}px "PingFang SC", "Microsoft YaHei", sans-serif`
    const pad = Math.round(fs * 0.6)
    const lh = Math.round(fs * 1.35)
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width))
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)'
    ctx.fillRect(w - tw - pad * 3, h - lh * lines.length - pad * 2, tw + pad * 3, lh * lines.length + pad * 2)
    ctx.fillStyle = '#fff'
    ctx.textBaseline = 'top'
    lines.forEach((l, i) => ctx.fillText(l, w - tw - pad * 1.5, h - lh * (lines.length - i) - pad))
  }
  return canvas.toDataURL('image/jpeg', quality)
}

async function decode(file) {
  // createImageBitmap 会按 EXIF 方向转正（手机竖拍的照片不会横过来）
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      /* 老浏览器不认识参数，退回 <img> */
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } catch {
    throw new Error('无法读取这张照片（请用 JPG / PNG 格式）')
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** data URL 的大致字节数 */
export const dataUrlBytes = (u) => Math.round(((u.length - u.indexOf(',') - 1) * 3) / 4)

/**
 * 定位一次。返回 { lnglat: GCJ-02, accuracy: 米, by: 'gps' }。
 * 浏览器只在 HTTPS（或 localhost）下允许定位，内网部署要配证书，见 docs/DEPLOY-OFFLINE.md。
 */
export function locate({ timeout = 12_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!window.isSecureContext) return reject(new Error('当前不是 HTTPS 访问，浏览器禁止定位，请在地图上手动选点'))
    if (!navigator.geolocation) return reject(new Error('此浏览器不支持定位，请在地图上手动选点'))
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const [lng, lat] = wgs84ToGcj02(p.coords.longitude, p.coords.latitude)
        resolve({ lnglat: [+lng.toFixed(6), +lat.toFixed(6)], accuracy: Math.round(p.coords.accuracy), by: 'gps' })
      },
      (e) => {
        const why = { 1: '没有定位权限（请在浏览器设置里允许）', 2: '暂时无法获取位置', 3: '定位超时' }[e.code] ?? e.message
        reject(new Error(`${why}，可以在地图上手动选点`))
      },
      { enableHighAccuracy: true, timeout, maximumAge: 30_000 },
    )
  })
}
