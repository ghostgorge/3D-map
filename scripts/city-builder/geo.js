/**
 * 城市包生成用的几何工具（纯函数，无依赖，可单测）。
 *
 * 坐标约定与平台一致：
 *   经纬度一律先转成 GCJ-02（高德坐标），再以 origin 为切点做等距圆柱投影，÷ metersPerUnit；
 *   x 向东为正，z 向南为正（-Z = 正北）。与 src/gis/projection.js 的公式逐字一致。
 */

const R = 6378137
const DEG = Math.PI / 180

/* ------------------------------------------------------------------ *
 * WGS-84 → GCJ-02（OSM 是 WGS-84，高德与平台是 GCJ-02）
 * 公开的标准近似算法，误差在 1 米量级；中国境外不偏移。
 * ------------------------------------------------------------------ */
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

/* ------------------------------------------------------------------ *
 * 投影
 * ------------------------------------------------------------------ */
export function makeProjection(origin, metersPerUnit = 50) {
  const mLng = R * DEG * Math.cos(origin.lat * DEG)
  const mLat = R * DEG
  const round = (v) => Math.round(v * 100) / 100
  return {
    /** GCJ-02 经纬度 → 场景 [x, z]（保留两位小数，约 0.5 米） */
    toScene: ([lng, lat]) => [round(((lng - origin.lng) * mLng) / metersPerUnit), round(-((lat - origin.lat) * mLat) / metersPerUnit)],
    toLngLat: ([x, z]) => [origin.lng + (x * metersPerUnit) / mLng, origin.lat - (z * metersPerUnit) / mLat],
  }
}

/* ------------------------------------------------------------------ *
 * 折线 / 多边形
 * ------------------------------------------------------------------ */
function segDist2(p, a, b) {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const L = dx * dx + dz * dz
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L : 0
  t = Math.max(0, Math.min(1, t))
  const x = a[0] + t * dx - p[0]
  const z = a[1] + t * dz - p[1]
  return x * x + z * z
}
export const distToSegment = (p, a, b) => Math.sqrt(segDist2(p, a, b))

/** Douglas-Peucker 抽稀（迭代实现，长折线不会爆栈） */
export function simplify(pts, tol) {
  if (pts.length <= 2) return pts.slice()
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  const t2 = tol * tol
  while (stack.length) {
    const [i, j] = stack.pop()
    let best = -1
    let idx = -1
    for (let k = i + 1; k < j; k++) {
      const d = segDist2(pts[k], pts[i], pts[j])
      if (d > best) {
        best = d
        idx = k
      }
    }
    if (best > t2) {
      keep[idx] = 1
      stack.push([i, idx], [idx, j])
    }
  }
  return pts.filter((_, k) => keep[k])
}

/** 闭合环抽稀：首尾相同的点去掉，按两段分别抽稀，保证至少留下 3 个点 */
export function simplifyRing(ring, tol) {
  let r = ring
  if (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]) r = r.slice(0, -1)
  if (r.length < 4) return r
  // 从离首点最远的点切开，避免首点恰在长直边中间时被误删
  let far = 0
  let fd = -1
  for (let k = 1; k < r.length; k++) {
    const d = (r[k][0] - r[0][0]) ** 2 + (r[k][1] - r[0][1]) ** 2
    if (d > fd) {
      fd = d
      far = k
    }
  }
  const a = simplify(r.slice(0, far + 1), tol)
  const b = simplify([...r.slice(far), r[0]], tol)
  const out = [...a, ...b.slice(1, -1)]
  return out.length >= 3 ? out : r
}

export function polylineLength(pts) {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  return s
}

/** 有符号面积（场景坐标，z 向南）。绝对值即面积，单位² */
export function ringArea(ring) {
  let s = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1])
  return s / 2
}

export function ringCentroid(ring) {
  let a = 0
  let cx = 0
  let cz = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
    a += f
    cx += (ring[j][0] + ring[i][0]) * f
    cz += (ring[j][1] + ring[i][1]) * f
  }
  if (Math.abs(a) < 1e-9) {
    const n = ring.length
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n]
  }
  return [cx / (3 * a), cz / (3 * a)]
}

export function pointInRing(p, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

export function bbox(pts) {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of pts) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minX, maxX, minZ, maxZ }
}

/**
 * 把折线裁到正方形 ±E 内（逐段 Liang–Barsky），出界的部分切掉，可能切成多段。
 * 两端都在框外、中间穿过框的线段也能正确保留中间那截。
 */
export function clipPolyline(pts, E) {
  const rd = (v) => Math.round(v * 100) / 100
  const clipSeg = (a, b) => {
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    let t0 = 0
    let t1 = 1
    for (const [p, q] of [[-dx, a[0] + E], [dx, E - a[0]], [-dz, a[1] + E], [dz, E - a[1]]]) {
      if (p === 0) {
        if (q < 0) return null
        continue
      }
      const t = q / p
      if (p < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
      if (t0 > t1) return null
    }
    return { t0, t1, p0: t0 === 0 ? a : [rd(a[0] + t0 * dx), rd(a[1] + t0 * dz)], p1: t1 === 1 ? b : [rd(a[0] + t1 * dx), rd(a[1] + t1 * dz)] }
  }
  const out = []
  let cur = null
  for (let i = 1; i < pts.length; i++) {
    const c = clipSeg(pts[i - 1], pts[i])
    if (!c) {
      if (cur) out.push(cur)
      cur = null
      continue
    }
    if (!cur || c.t0 > 0) {
      if (cur) out.push(cur)
      cur = [c.p0]
    }
    cur.push(c.p1)
    if (c.t1 < 1) {
      out.push(cur)
      cur = null
    }
  }
  if (cur) out.push(cur)
  return out.filter((s) => s.length >= 2)
}

/**
 * 把首尾相接的若干段折线串成尽量长的链（OSM 的一条路常被拆成几十个 way）。
 * 端点在 eps 内即视为相接；返回链数组，按长度从长到短。
 */
export function chainLines(lines, eps = 1e-7) {
  const key = (p) => `${Math.round(p[0] / eps)},${Math.round(p[1] / eps)}`
  const pool = lines.filter((l) => l.length >= 2).map((l) => l.slice())
  const used = new Uint8Array(pool.length)
  const ends = new Map()
  pool.forEach((l, i) => {
    for (const k of [key(l[0]), key(l.at(-1))]) {
      if (!ends.has(k)) ends.set(k, [])
      ends.get(k).push(i)
    }
  })
  const take = (k) => {
    const list = ends.get(k) ?? []
    for (const i of list) if (!used[i]) return i
    return -1
  }
  const chains = []
  for (let s = 0; s < pool.length; s++) {
    if (used[s]) continue
    used[s] = 1
    let chain = pool[s]
    // 向尾部延伸
    for (;;) {
      const i = take(key(chain.at(-1)))
      if (i < 0) break
      used[i] = 1
      const l = key(pool[i][0]) === key(chain.at(-1)) ? pool[i] : pool[i].slice().reverse()
      chain = chain.concat(l.slice(1))
    }
    // 向头部延伸
    for (;;) {
      const i = take(key(chain[0]))
      if (i < 0) break
      used[i] = 1
      const l = key(pool[i].at(-1)) === key(chain[0]) ? pool[i] : pool[i].slice().reverse()
      chain = l.slice(0, -1).concat(chain)
    }
    chains.push(chain)
  }
  return chains.sort((a, b) => b.length - a.length)
}

/** 确定性的伪随机（与 src/data/city.js 的 mulberry32 相同），演示数据要每次生成一样 */
export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const r1 = (v) => Math.round(v * 10) / 10
export const r2 = (v) => Math.round(v * 100) / 100
