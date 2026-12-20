/**
 * 原始 GIS 数据 → 城市包（city.json + geometry.json）。纯函数：同样的输入永远得到同样的输出。
 *
 * 输入（都可以从缓存或测试夹具来）：
 *   boundary  行政区边界 { crs, name, rings, center?, streets? }（高德或 OSM）
 *   osm       normalizeOsm() 的结果：水系、路网、用地、POI
 *   pois      可选，高德 POI { crs: 'gcj02', pois: [{ name, kind, at }] }
 *   meta      { id, adcode, name, city, province, en? }
 *   options   { metersPerUnit=50, origin?: { lng, lat }, generatedAt? }
 *
 * 处理步骤（每一步的取舍规则都写在函数注释里，方便按城市调参）：
 *   1. 统一转 GCJ-02 → 以临时原点投影 → 栅格化建成区（用地 + 路网密度）→ 找连通组团
 *   2. 定原点：最有代表性的景点（hero 地标），没有就用主城区重心；以它为切点重新投影
 *   3. 主城区 k-means 分片区，按用地构成 / 设施定风格；周边组团成为独立片区
 *   4. 水面（含岛）、河道、道路：串链、裁剪、抽稀、按等级取舍
 *   5. 地标：按类别打分挑选；演示数据（变电站、环境站、飞线、OD、事件）用真实名称合成
 */
import {
  bbox,
  chainLines,
  clipPolyline,
  makeProjection,
  mulberry32,
  pointInRing,
  polylineLength,
  r1,
  r2,
  ringArea,
  ringCentroid,
  simplify,
  simplifyRing,
  wgs84ToGcj02,
} from './geo.js'

export const BUILDER_VERSION = 1
const CELL = 4 // 建成区栅格边长（场景单位；50 m/单位时为 200 m）

/* ------------------------------------------------------------------ *
 * 片区风格模板（取自东昌府区手工调好的数值）
 * ------------------------------------------------------------------ */
export const STYLE_TEMPLATES = {
  commercial: {
    color: '#b48cff', accent: '#d0b0ff', heightRange: [0.7, 3.4], density: 0.68, popBase: 19000, suffix: '商务区',
    metrics: [['商业体量', '万㎡', 260, 400], ['日均客流', '万人次', 18, 30], ['写字楼租金', '元/㎡·月', 62, 100], ['夜经济指数', '', 82, 100]],
  },
  cbd: {
    color: '#4ea8ff', accent: '#00e5ff', heightRange: [0.8, 5.2], density: 0.7, popBase: 12000, suffix: '新城',
    metrics: [['规上企业', '家', 420, 800], ['楼宇入驻率', '%', 86, 100], ['年产值', '亿元', 380, 600], ['研发投入', '亿元', 12, 30]],
  },
  campus: {
    color: '#39f0c3', accent: '#7dffb0', heightRange: [0.5, 2.2], density: 0.58, popBase: 15000, suffix: '科教片区',
    metrics: [['在校师生', '万人', 4.2, 8], ['科研平台', '个', 36, 60], ['绿化覆盖率', '%', 46, 100], ['床位数', '张', 3200, 6000]],
  },
  hub: {
    color: '#ff5c7a', accent: '#ff8aa0', heightRange: [0.4, 2.6], density: 0.56, popBase: 9800, suffix: '枢纽片区',
    metrics: [['日发送量', '万人次', 3.6, 8], ['公交线路', '条', 42, 80], ['停车泊位', '个', 8600, 15000], ['枢纽准点率', '%', 97, 100]],
  },
  resort: {
    color: '#3fd0ff', accent: '#2ea7ff', heightRange: [0.3, 1.6], density: 0.5, popBase: 6500, suffix: '滨水片区',
    metrics: [['水域面积', 'km²', 4.2, 10], ['水质指数', '', 92, 100], ['滨水绿道', 'km', 18, 40], ['年游客量', '万人次', 260, 600]],
  },
  industrial: {
    color: '#ffd35c', accent: '#ffb454', heightRange: [0.3, 1.4], density: 0.5, popBase: 5200, suffix: '产业园区',
    metrics: [['园区企业', '家', 380, 600], ['综合能耗', '万吨标煤', 42, 80], ['安全监测点', '个', 1260, 2000], ['排放达标率', '%', 99, 100]],
  },
}
// cbd 的第二种配色（同一城市里多个 cbd 片区时轮换，避免撞色）
const CBD_ALT = { color: '#ff8a4c', accent: '#ff6b3d', heightRange: [0.6, 3.0], density: 0.6, popBase: 14500 }

const RIVER_PALETTES = [
  { deep: '#031a2a', shallow: '#0a5f8c', glow: '#3fd0ff' },
  { deep: '#04202e', shallow: '#0d7a9c', glow: '#5fe8ff' },
  { deep: '#06223a', shallow: '#1873a8', glow: '#7fd8ff' },
]

const ROAD_CLASS = { motorway: 'ring', trunk: 'ring', primary: 'arterial', secondary: 'secondary' }
const ROAD_W = { ring: 2.8, arterial: 2.2, secondary: 1.5 }
const ROAD_LIMIT = { ring: 30, arterial: 45, secondary: 35 }

/* ------------------------------------------------------------------ *
 * 地标候选
 * ------------------------------------------------------------------ */
const KIND_INFO = {
  attraction: { layer: 'tourism', score: 5, tag: '景区', height: 0.5 },
  museum: { layer: 'tourism', score: 4, tag: '博物馆', height: 0.5 },
  historic: { layer: 'tourism', score: 4, tag: '文保单位', height: 0.45 },
  theme_park: { layer: 'tourism', score: 3, tag: '主题乐园', height: 0.5 },
  zoo: { layer: 'tourism', score: 3, tag: '动物园', height: 0.4 },
  park: { layer: 'tourism', score: 2, tag: '城市公园', height: 0.35 },
  townhall: { layer: 'buildings', score: 3, tag: '政务中心', height: 0.9 },
  hospital: { layer: 'buildings', score: 3, tag: '医疗', height: 0.8 },
  university: { layer: 'buildings', score: 4, tag: '高校', height: 0.7 },
  college: { layer: 'buildings', score: 2, tag: '院校', height: 0.6 },
  mall: { layer: 'buildings', score: 3, tag: '商业综合体', height: 1.0 },
  station: { layer: 'traffic', score: 5, tag: '铁路客运站', height: 0.6 },
  bus_station: { layer: 'traffic', score: 2, tag: '客运站', height: 0.45 },
}
const LAYER_LIMIT = { tourism: 8, buildings: 8, traffic: 3 }

function kindOf(tags) {
  if (tags.railway === 'station' && (!tags.station || tags.station === 'train')) return 'station'
  if (tags.tourism === 'attraction') return 'attraction'
  if (tags.tourism === 'museum') return 'museum'
  if (tags.tourism === 'theme_park') return 'theme_park'
  if (tags.tourism === 'zoo') return 'zoo'
  if (tags.historic) return 'historic'
  if (tags.leisure === 'park') return 'park'
  if (tags.shop === 'mall') return 'mall'
  if (['townhall', 'hospital', 'university', 'college', 'bus_station'].includes(tags.amenity)) return tags.amenity
  return null
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */
const stripAdmin = (s) => String(s ?? '').replace(/(街道办事处|街道|办事处|镇|乡|社区|管理区|开发区)$/, '')
const cityShort = (s) => String(s ?? '').replace(/(市|地区|自治州|盟)$/, '')
const fmt = (v) => (v >= 100 ? Math.round(v) : v >= 10 ? r1(v) : r2(v))
function slug(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
}
function seedOf(s) {
  let h = 2166136261
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return h >>> 0
}

/** 统一转成 GCJ-02 的取点函数 */
const toGcj = (crs) => (crs === 'gcj02' ? (p) => p : (p) => wgs84ToGcj02(p[0], p[1]))

/* ------------------------------------------------------------------ *
 * 建成区栅格
 * ------------------------------------------------------------------ */
/**
 * 规则：格子中心落在居住 / 商业 / 工业用地内记 1 分，格内 tertiary 以上道路每 8 单位长度记 1 分（封顶 1），
 * 得分 ≥ 1 且在行政区内即为建成区。再做一次「闭运算」把零碎缺口补上。
 */
function urbanRaster({ landuse, roads, boundary, box }) {
  const nx = Math.ceil((box.maxX - box.minX) / CELL) + 1
  const nz = Math.ceil((box.maxZ - box.minZ) / CELL) + 1
  const score = new Float32Array(nx * nz)
  const kind = new Uint8Array(nx * nz) // 1 居住 2 商业 3 工业
  const ix = (x) => Math.floor((x - box.minX) / CELL)
  const iz = (z) => Math.floor((z - box.minZ) / CELL)
  const cx = (i) => box.minX + (i + 0.5) * CELL
  const cz = (j) => box.minZ + (j + 0.5) * CELL

  for (const p of landuse) {
    const b = bbox(p.ring)
    const k = p.kind
    for (let i = Math.max(0, ix(b.minX)); i <= Math.min(nx - 1, ix(b.maxX)); i++) {
      for (let j = Math.max(0, iz(b.minZ)); j <= Math.min(nz - 1, iz(b.maxZ)); j++) {
        if (!pointInRing([cx(i), cz(j)], p.ring)) continue
        score[j * nx + i] += 1
        if (kind[j * nx + i] < k) kind[j * nx + i] = k // 工业 > 商业 > 居住，混合时取后者
      }
    }
  }
  for (const r of roads) {
    for (let s = 1; s < r.pts.length; s++) {
      const [ax, az] = r.pts[s - 1]
      const [bx, bz] = r.pts[s]
      const len = Math.hypot(bx - ax, bz - az)
      const n = Math.max(1, Math.ceil(len / 1))
      for (let t = 0; t < n; t++) {
        const x = ax + ((bx - ax) * (t + 0.5)) / n
        const z = az + ((bz - az) * (t + 0.5)) / n
        const i = ix(x)
        const j = iz(z)
        if (i >= 0 && i < nx && j >= 0 && j < nz) score[j * nx + i] += Math.min(1, len / n / 8)
      }
    }
  }
  let on = new Uint8Array(nx * nz)
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const p = [cx(i), cz(j)]
      if (score[j * nx + i] >= 1 && boundary.some((ring) => pointInRing(p, ring))) on[j * nx + i] = 1
    }
  }
  // 闭运算：膨胀一格再腐蚀一格
  const morph = (src, dilate) => {
    const out = new Uint8Array(src.length)
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        let any = 0
        let all = 1
        for (let di = -1; di <= 1; di++) {
          for (let dj = -1; dj <= 1; dj++) {
            const a = i + di
            const b = j + dj
            const v = a >= 0 && a < nx && b >= 0 && b < nz ? src[b * nx + a] : 0
            any |= v
            all &= v
          }
        }
        out[j * nx + i] = dilate ? any : all
      }
    }
    return out
  }
  const closed = morph(morph(on, true), false)
  for (let k = 0; k < on.length; k++) on[k] = on[k] | closed[k]

  // 连通组团（8 邻域）
  const comp = new Int32Array(nx * nz).fill(-1)
  const blobs = []
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || comp[s] >= 0) continue
    const cells = []
    const stack = [s]
    comp[s] = blobs.length
    while (stack.length) {
      const k = stack.pop()
      const i = k % nx
      const j = (k - i) / nx
      cells.push({ x: cx(i), z: cz(j), kind: kind[k] })
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const a = i + di
          const b = j + dj
          if (a < 0 || a >= nx || b < 0 || b >= nz) continue
          const kk = b * nx + a
          if (on[kk] && comp[kk] < 0) {
            comp[kk] = blobs.length
            stack.push(kk)
          }
        }
      }
    }
    blobs.push({ cells })
  }
  return blobs.sort((a, b) => b.cells.length - a.cells.length)
}

const cellKm2 = (mpu) => ((CELL * mpu) / 1000) ** 2

function stats(cells) {
  const n = cells.length
  const mx = cells.reduce((s, c) => s + c.x, 0) / n
  const mz = cells.reduce((s, c) => s + c.z, 0) / n
  const sx = Math.sqrt(cells.reduce((s, c) => s + (c.x - mx) ** 2, 0) / n)
  const sz = Math.sqrt(cells.reduce((s, c) => s + (c.z - mz) ** 2, 0) / n)
  return { n, mx, mz, sx, sz }
}

/** 组团 → 轴对齐椭圆（平台的 urbanBlobs 用椭圆掩膜，中心 70% 半径内满建成度） */
function ellipseOf(cells, w, name) {
  const s = stats(cells)
  return { name, x: r1(s.mx), z: r1(s.mz), rx: r1(Math.max(6, 2.2 * s.sx + CELL)), rz: r1(Math.max(6, 2.2 * s.sz + CELL)), w }
}

/** 确定性 k-means：最远点初始化，迭代 30 轮 */
function kmeans(cells, k) {
  const s = stats(cells)
  let first = cells[0]
  let best = Infinity
  for (const c of cells) {
    const d = (c.x - s.mx) ** 2 + (c.z - s.mz) ** 2
    if (d < best) {
      best = d
      first = c
    }
  }
  const cents = [[first.x, first.z]]
  while (cents.length < k) {
    let far = null
    let fd = -1
    for (const c of cells) {
      const d = Math.min(...cents.map(([x, z]) => (c.x - x) ** 2 + (c.z - z) ** 2))
      if (d > fd) {
        fd = d
        far = c
      }
    }
    cents.push([far.x, far.z])
  }
  let assign = new Int32Array(cells.length)
  for (let it = 0; it < 30; it++) {
    cells.forEach((c, i) => {
      let bi = 0
      let bd = Infinity
      cents.forEach(([x, z], j) => {
        const d = (c.x - x) ** 2 + (c.z - z) ** 2
        if (d < bd) {
          bd = d
          bi = j
        }
      })
      assign[i] = bi
    })
    for (let j = 0; j < k; j++) {
      const mine = cells.filter((_, i) => assign[i] === j)
      if (mine.length) cents[j] = [mine.reduce((a, c) => a + c.x, 0) / mine.length, mine.reduce((a, c) => a + c.z, 0) / mine.length]
    }
  }
  return cents.map((_, j) => cells.filter((__, i) => assign[i] === j)).filter((g) => g.length)
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */
export function buildCity({ boundary, osm, pois = null, meta, options = {} }) {
  const mpu = options.metersPerUnit ?? 50
  const report = { warnings: [], counts: {} }
  const warn = (m) => report.warnings.push(m)
  const rand = mulberry32(seedOf(meta.adcode || meta.id))

  /* ---------- 0. 统一到 GCJ-02 ---------- */
  const B = toGcj(boundary.crs)
  const boundaryGcj = boundary.rings.map((r) => r.map(B))
  const O = toGcj(osm.crs)
  const polys = osm.polygons.map((p) => ({ ...p, outer: p.outer.map((r) => r.map(O)), inner: p.inner.map((r) => r.map(O)) }))
  const lines = osm.lines.map((l) => ({ ...l, pts: l.pts.map(O) }))
  const points = osm.points.map((p) => ({ ...p, at: O(p.at) }))
  const P = pois ? toGcj(pois.crs) : null
  const amapPois = pois ? pois.pois.map((p) => ({ ...p, at: P(p.at) })) : []
  const streets = (boundary.streets ?? []).map((s) => ({ ...s, at: B(s.at) }))

  // 临时原点：边界外接框中心
  const allB = boundaryGcj.flat()
  const lngs = allB.map((p) => p[0])
  const lats = allB.map((p) => p[1])
  const tmpOrigin = { lng: (Math.min(...lngs) + Math.max(...lngs)) / 2, lat: (Math.min(...lats) + Math.max(...lats)) / 2 }

  /* ---------- 1. 建成区（临时投影） ---------- */
  const landuseOf = (tags) => ({ residential: 1, commercial: 2, retail: 2, industrial: 3 })[tags.landuse] ?? 0
  const analyse = (origin) => {
    const pj = makeProjection(origin, mpu)
    const bnd = boundaryGcj.map((r) => r.map(pj.toScene))
    const landuse = []
    for (const p of polys) {
      const k = landuseOf(p.tags)
      if (k) for (const ring of p.outer) landuse.push({ kind: k, ring: ring.map(pj.toScene) })
    }
    const denseRoads = lines.filter((l) => /^(motorway|trunk|primary|secondary|tertiary)$/.test(l.tags.highway ?? '')).map((l) => ({ pts: l.pts.map(pj.toScene) }))
    const box = bbox(bnd.flat())
    return { pj, bnd, blobs: urbanRaster({ landuse, roads: denseRoads, boundary: bnd, box }) }
  }
  let A = analyse(tmpOrigin)
  if (!A.blobs.length) throw new Error('没有识别出建成区：OSM 用地与路网数据太少（检查查询范围，或用 --origin 手工指定原点）')

  /* ---------- 地标候选（经纬度阶段就能确定） ---------- */
  const cands = []
  const pushCand = (name, kind, at, extra = {}) => {
    if (!name || !KIND_INFO[kind]) return
    cands.push({ name: String(name).trim(), kind, at, ...extra })
  }
  if (amapPois.length) {
    for (const p of amapPois) pushCand(p.name, p.kind, p.at, { src: 'amap' })
  }
  for (const p of points) {
    const k = kindOf(p.tags)
    if (k && !p.tags._label) pushCand(p.tags.name, k, p.at, { tags: p.tags, src: 'osm' })
  }
  for (const p of polys) {
    const k = kindOf(p.tags)
    if (!k || !p.tags.name) continue
    const ring = p.outer[0]
    pushCand(p.tags.name, k, ringCentroid(ring), { tags: p.tags, src: 'osm', areaDeg: Math.abs(ringArea(ring)) })
  }

  /* ---------- 2. 定原点 ---------- */
  const mainTmp = A.blobs[0]
  const inMain = (pj, at, blob) => {
    const [x, z] = pj.toScene(at)
    return blob.cells.some((c) => Math.abs(c.x - x) <= CELL && Math.abs(c.z - z) <= CELL)
  }
  const scoreCand = (c, pj, blob) => {
    let s = KIND_INFO[c.kind].score
    if (c.tags?.wikidata) s += 3
    if (c.tags?.wikipedia) s += 2
    if (c.tags?.['name:en']) s += 1
    if (c.tags?.heritage) s += 2
    if (c.src === 'amap') s += 1
    if (c.kind === 'park' && c.areaDeg) s += Math.min(3, Math.log10(1 + c.areaDeg * 1e7))
    if (blob && inMain(pj, c.at, blob)) s += 2
    return s
  }
  let origin = options.origin ?? null
  let heroName = null
  if (!origin) {
    const tour = cands
      .filter((c) => KIND_INFO[c.kind].layer === 'tourism' && c.kind !== 'park' && inMain(A.pj, c.at, mainTmp))
      .map((c) => ({ c, s: scoreCand(c, A.pj, mainTmp) }))
      .sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name))
    if (tour.length) {
      heroName = tour[0].c.name
      origin = { lng: tour[0].c.at[0], lat: tour[0].c.at[1] }
    } else {
      const s = stats(mainTmp.cells)
      const [lng, lat] = A.pj.toLngLat([s.mx, s.mz])
      origin = { lng, lat }
      warn('主城区内没有找到景点，原点取主城区重心')
    }
  }
  origin = { lng: Math.round(origin.lng * 1e6) / 1e6, lat: Math.round(origin.lat * 1e6) / 1e6 }
  A = analyse(origin)
  const { pj, bnd } = A
  const S = pj.toScene
  const main = A.blobs[0]

  /* ---------- 场景范围 ---------- */
  const dists = main.cells.map((c) => Math.hypot(c.x, c.z)).sort((a, b) => a - b)
  const p95 = dists[Math.floor(dists.length * 0.95)] ?? 60
  const extent = Math.min(240, Math.max(60, Math.ceil((p95 * 1.15) / 10) * 10))
  const near = (p, f = 1.2) => Math.abs(p[0]) <= extent * f && Math.abs(p[1]) <= extent * f
  const km2 = cellKm2(mpu)
  report.counts.mainUrbanKm2 = r1(main.cells.length * km2)

  /* ---------- 3. 片区 ---------- */
  const mainKm2 = main.cells.length * km2
  const k = Math.max(3, Math.min(7, Math.round(mainKm2 / 12)))
  const groups = kmeans(main.cells.filter((c) => near([c.x, c.z], 1)), k).map((cells) => ({ cells, satellite: false }))
  const satellites = A.blobs
    .slice(1)
    .filter((b) => b.cells.length * km2 >= 2.5)
    .map((b) => ({ b, s: stats(b.cells) }))
    .filter(({ s }) => near([s.mx, s.mz], 1))
    .slice(0, 2)
  for (const { b } of satellites) groups.push({ cells: b.cells, satellite: true })

  // 设施（投影后）用于定风格
  const sceneCands = cands.map((c) => ({ ...c, pos: S(c.at) }))
  const waterPolys = polys.filter((p) => p.tags.natural === 'water' || p.tags.landuse === 'reservoir')
  const waterScene = waterPolys.map((p) => p.outer.map((r) => r.map(S)))
  const inCells = (pos, cells) => cells.some((c) => Math.abs(c.x - pos[0]) <= CELL / 2 + 1 && Math.abs(c.z - pos[1]) <= CELL / 2 + 1)

  const groupInfo = groups.map((g, gi) => {
    const s = stats(g.cells)
    const n = g.cells.length
    const share = (kd) => g.cells.filter((c) => c.kind === kd).length / n
    const has = (kinds) => sceneCands.some((c) => kinds.includes(c.kind) && inCells(c.pos, g.cells))
    // 水面占比：格子中心落在水面里的比例（栅格里已排除了水面，这里看组团外接框）
    const b = bbox(g.cells.map((c) => [c.x, c.z]))
    let wet = 0
    let tot = 0
    for (let x = b.minX; x <= b.maxX; x += CELL) {
      for (let z = b.minZ; z <= b.maxZ; z += CELL) {
        tot++
        if (waterScene.some((rings) => rings.some((r) => pointInRing([x, z], r)))) wet++
      }
    }
    return {
      gi, s, n, b, satellite: g.satellite, cells: g.cells,
      industrial: share(3), commercial: share(2),
      university: has(['university']), station: has(['station']), water: tot ? wet / tot : 0,
      core: Math.hypot(s.mx, s.mz),
    }
  })

  // 风格分配：一条规则只用一次（除了工业 / cbd），保证一个城市里风格有变化
  const styleOf = new Map()
  const take = (pred, style, sortKey) => {
    const free = groupInfo.filter((g) => !styleOf.has(g.gi) && pred(g)).sort(sortKey)
    if (free.length) styleOf.set(free[0].gi, style)
  }
  take((g) => !g.satellite, 'commercial', (a, b) => a.core - b.core) // 离原点最近的是老城商务核心
  for (const g of groupInfo) if (!styleOf.has(g.gi) && g.industrial > 0.35) styleOf.set(g.gi, 'industrial')
  take((g) => g.station, 'hub', (a, b) => a.n - b.n)
  take((g) => g.university, 'campus', (a, b) => a.n - b.n)
  take((g) => g.water > 0.12, 'resort', (a, b) => b.water - a.water)
  for (const g of groupInfo) if (!styleOf.has(g.gi)) styleOf.set(g.gi, g.satellite ? 'industrial' : 'cbd')

  // 命名：最近的街道 / 镇名（高德街道或 OSM place），没有就用方位
  const placeNames = [
    ...streets.map((s) => ({ name: s.name, pos: S(s.at) })),
    ...points.filter((p) => p.tags.place && p.tags.name).map((p) => ({ name: p.tags.name, pos: S(p.at) })),
  ]
  const DIRS = [
    ['north', '城北'], ['northeast', '城东北'], ['east', '城东'], ['southeast', '城东南'],
    ['south', '城南'], ['southwest', '城西南'], ['west', '城西'], ['northwest', '城西北'],
  ]
  const dirOf = (x, z) => {
    if (Math.hypot(x, z) < 18) return ['center', '中心']
    const a = (Math.atan2(x, -z) * 180) / Math.PI // 0 = 北，顺时针
    return DIRS[Math.round(((a + 360) % 360) / 45) % 8]
  }
  const usedNames = new Set()
  const usedIds = new Set()
  let cbdCount = 0
  const districts = groupInfo.map((g) => {
    const style = styleOf.get(g.gi)
    const T = { ...STYLE_TEMPLATES[style], ...(style === 'cbd' && cbdCount++ % 2 === 1 ? CBD_ALT : {}) }
    const [dirId, dirName] = dirOf(g.s.mx, g.s.mz)
    const place = placeNames
      .filter((p) => !usedNames.has(stripAdmin(p.name)) && stripAdmin(p.name).length >= 2 && inCells(p.pos, g.cells))
      .sort((a, b) => Math.hypot(a.pos[0] - g.s.mx, a.pos[1] - g.s.mz) - Math.hypot(b.pos[0] - g.s.mx, b.pos[1] - g.s.mz))[0]
    const base = place ? stripAdmin(place.name) : dirName
    usedNames.add(base)
    let id = dirId
    for (let i = 2; usedIds.has(id); i++) id = `${dirId}-${i}`
    usedIds.add(id)
    const areaKm2 = g.n * km2
    // 外接框取 3%–97% 分位，避免一两个离群格子把片区拉得很大
    const xs = g.cells.map((c) => c.x).sort((a, b) => a - b)
    const zs = g.cells.map((c) => c.z).sort((a, b) => a - b)
    const q = (arr, f) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * f)))]
    const bounds = {
      minX: r1(q(xs, 0.03) - CELL / 2), maxX: r1(q(xs, 0.97) + CELL / 2),
      minZ: r1(q(zs, 0.03) - CELL / 2), maxZ: r1(q(zs, 0.97) + CELL / 2),
    }
    const size = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ)
    const cx = r1(g.s.mx)
    const cz = r1(g.s.mz)
    const pop = (areaKm2 * T.popBase * (0.6 + rand() * 0.25)) / 1e4
    return {
      id,
      name: `${base}${T.suffix}`,
      short: `${base}${T.suffix.slice(0, 2)}`.slice(0, 6),
      color: T.color,
      accent: T.accent,
      center: [cx, cz],
      focus: { pos: [cx, r1(Math.max(24, size * 0.55 + 10)), r1(cz + Math.max(32, size * 0.9))], target: [cx, 2, cz] },
      bounds,
      heightRange: T.heightRange,
      density: T.density,
      style,
      area: `${r1(areaKm2)} km²`,
      population: `${r1(pop)} 万`,
      intro: `${base}一带的${{ commercial: '老城商务', cbd: '新城', campus: '科教', hub: '交通枢纽', resort: '滨水休闲', industrial: '产业' }[style]}组团，由 OSM 用地与路网自动划分（约 ${r1(areaKm2)} km²）。可在 city.json 中改写简介与指标。`,
      metrics: STYLE_TEMPLATES[style].metrics.map(([label, unit, v, max]) => ({ label, value: fmt(v * (0.85 + rand() * 0.3)), unit, max })),
      popBase: T.popBase,
      aliases: [...new Set([base, dirName].filter((s) => s.length >= 2))],
      _n: g.n,
    }
  })
  // 数组顺序 = 归属优先级：小片区在前（与平台 districtAt 的约定一致）
  districts.sort((a, b) => a._n - b._n)
  for (const d of districts) delete d._n
  const districtAt = (x, z) => districts.find((d) => x >= d.bounds.minX && x <= d.bounds.maxX && z >= d.bounds.minZ && z <= d.bounds.maxZ) ?? null

  // 建成区椭圆：每个片区一个（满权重），外加范围内的其他小组团
  const urbanBlobs = groupInfo.map((g) => {
    const d = districts.find((x) => x.center[0] === r1(g.s.mx) && x.center[1] === r1(g.s.mz))
    return ellipseOf(g.cells, g.satellite ? 0.85 : 1, d?.name ?? '组团')
  })
  for (const b of A.blobs.slice(1)) {
    if (urbanBlobs.length >= 14) break
    const s = stats(b.cells)
    if (b.cells.length * km2 < 0.6 || !near([s.mx, s.mz], 1) || groups.some((g) => g.cells === b.cells)) continue
    urbanBlobs.push(ellipseOf(b.cells, 0.55, '外围组团'))
  }

  /* ---------- 4a. 水面与岛 ---------- */
  const areas = []
  const islands = []
  const waterCands = waterPolys
    .flatMap((p) => p.outer.map((ring, i) => ({ p, ring: ring.map(S), inner: i === 0 ? p.inner.map((r) => r.map(S)) : [] })))
    .map((w) => ({ ...w, area: Math.abs(ringArea(w.ring)) }))
    .filter((w) => w.area >= 8 && near(ringCentroid(w.ring), 1.3))
    .sort((a, b) => b.area - a.area || a.p.id.localeCompare(b.p.id))
    .slice(0, 14)
  waterCands.forEach((w, i) => {
    const id = `water-${i + 1}`
    const isl = []
    w.inner
      .map((r) => simplifyRing(r, 0.2))
      .filter((r) => r.length >= 3 && Math.abs(ringArea(r)) >= 0.8)
      .forEach((r, j) => {
        const iid = `${id}-island-${j + 1}`
        islands.push({ id: iid, name: '岛', ring: r, outline: 'islet' })
        isl.push(iid)
      })
    areas.push({ id, name: w.p.tags.name ?? '水面', ring: simplifyRing(w.ring, 0.25), islands: isl })
  })
  const inWater = (p) => areas.some((a) => pointInRing(p, a.ring))

  /* ---------- 4b. 河道 ---------- */
  const byName = new Map()
  for (const l of lines) {
    if (!/^(river|canal)$/.test(l.tags.waterway ?? '')) continue
    const key = `${l.tags.waterway}|${l.tags.name ?? l.id}`
    if (!byName.has(key)) byName.set(key, [])
    byName.get(key).push(l)
  }
  const rivers = []
  for (const [key, ls] of byName) {
    const [kind, name] = key.split('|')
    for (const chain of chainLines(ls.map((l) => l.pts))) {
      for (const part of clipPolyline(chain.map(S), extent * 1.2)) {
        const pts = simplify(part, 0.3)
        const len = polylineLength(pts)
        if (len < 15) continue
        const mid = pts[Math.floor(pts.length / 2)]
        if (inWater(mid)) continue // 已经画成水面的宽河道不再重复画中线
        const tagW = Number.parseFloat(ls[0].tags.width) / mpu
        const width = Number.isFinite(tagW) ? Math.min(4.5, Math.max(1.2, tagW)) : kind === 'canal' ? 1.8 : 2.6
        rivers.push({ name: ls[0].tags.name ? name : kind === 'canal' ? '运河' : '河道', width: r1(width), pts, len })
      }
    }
  }
  rivers.sort((a, b) => b.len - a.len || a.name.localeCompare(b.name))
  const riverOut = rivers.slice(0, 8).map((r, i) => ({ id: `river-${i + 1}`, name: r.name, width: r.width, pts: r.pts, palette: RIVER_PALETTES[i % RIVER_PALETTES.length] }))

  /* ---------- 4c. 道路 ---------- */
  const roadGroups = new Map()
  for (const l of lines) {
    const cls = ROAD_CLASS[l.tags.highway]
    if (!cls) continue
    const name = l.tags.name ?? l.tags.ref ?? ''
    const key = `${cls}|${name || l.id}`
    if (!roadGroups.has(key)) roadGroups.set(key, { cls, name, ls: [] })
    roadGroups.get(key).ls.push(l)
  }
  const roadsAll = []
  for (const { cls, name, ls } of roadGroups.values()) {
    const kept = []
    for (const chain of chainLines(ls.map((l) => l.pts))) {
      for (const part of clipPolyline(chain.map(S), extent * 1.05)) {
        const pts = simplify(part, 0.3)
        const len = polylineLength(pts)
        if (len < 8) continue
        // 双向分幅的路（两条平行 way）只留一条：中点离已保留的同名路 < 1.5 单位就跳过
        const mid = pts[Math.floor(pts.length / 2)]
        if (kept.some((k) => nearLine(mid, k.pts, 1.8))) continue
        kept.push({ cls, name: name || '道路', pts, len })
      }
    }
    roadsAll.push(...kept)
  }
  const roads = []
  for (const cls of ['ring', 'arterial', 'secondary']) {
    roadsAll
      .filter((r) => r.cls === cls)
      .sort((a, b) => b.len - a.len || a.name.localeCompare(b.name))
      .slice(0, ROAD_LIMIT[cls])
      .forEach((r) => roads.push(r))
  }
  const roadOut = roads.map((r, i) => ({ id: `road-${String(i + 1).padStart(3, '0')}`, name: r.name, cls: r.cls, w: ROAD_W[r.cls], pts: r.pts }))
  if (!roadOut.length) throw new Error('范围内没有主次干道（OSM highway=primary/secondary/trunk/motorway），无法生成路网')

  /* ---------- 5a. 地标 ---------- */
  const picked = []
  // 只收区界以内的（外扩 1 单位容差），邻区的景点不算本区地标
  const inBoundary = (p) => bnd.some((r) => pointInRing(p, r)) || bnd.some((r) => nearLine(p, [...r, r[0]], 1))
  const ranked = sceneCands
    .filter((c) => near(c.pos, 1.35) && inBoundary(c.pos))
    .map((c) => ({ ...c, score: scoreCand(c, pj, main) + (c.name === heroName ? 10 : 0) }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
  const perLayer = { tourism: 0, buildings: 0, traffic: 0 }
  for (const c of ranked) {
    const layer = KIND_INFO[c.kind].layer
    if (perLayer[layer] >= LAYER_LIMIT[layer]) continue
    // 同名、太近、或同一单位的不同部分（前 4 个字相同，如「浙江大学紫金港校区 / 浙江大学玉泉校区」）只留一个
    const stem = (n) => n.replace(/\s+/g, '').slice(0, 4)
    if (picked.some((p) => p.name === c.name || (stem(p.name).length >= 4 && stem(p.name) === stem(c.name)) || Math.hypot(p.pos[0] - c.pos[0], p.pos[1] - c.pos[1]) < 2.5)) continue
    perLayer[layer]++
    picked.push(c)
  }
  const lmIds = new Set()
  const landmarks = picked.map((c, i) => {
    const info = KIND_INFO[c.kind]
    let id = slug(c.tags?.['name:en']) || `lm-${String(i + 1).padStart(2, '0')}`
    for (let n = 2; lmIds.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`
    lmIds.add(id)
    const pos = [r1(c.pos[0]), r1(c.pos[1])]
    return {
      id,
      name: c.name,
      en: c.tags?.['name:en'] ?? '',
      layer: info.layer,
      district: districtAt(pos[0], pos[1])?.id ?? null,
      pos,
      height: info.height,
      tag: info.tag,
      desc: `${c.name}（${info.tag}）。位置取自${c.src === 'amap' ? '高德 POI' : ` ${osm.source ?? 'OpenStreetMap'}`}，接入高德后按名称自动校准；简介与数据项可在 city.json 或配置后台修改。`,
      metrics: [
        { label: info.layer === 'tourism' ? '今日客流' : info.layer === 'traffic' ? '今日客流' : '在线设备', value: `${Math.round(800 + rand() * 9000).toLocaleString('en-US')} ${info.layer === 'buildings' ? '台' : '人'}` },
        { label: '运行状态', value: '正常' },
      ],
      amapQuery: c.name,
      ...(c.name === heroName && { hero: true }),
    }
  })
  if (!landmarks.some((l) => l.hero) && landmarks.length) {
    const t = landmarks.find((l) => l.layer === 'tourism') ?? landmarks[0]
    t.hero = true
  }
  // 平台演示节点：城市大数据中心，放在新城（cbd）片区中心附近，飞线汇聚于此
  const dcHost = districts.find((d) => d.style === 'cbd') ?? districts.at(-1)
  const dcPos = [r1(dcHost.center[0] + 4), r1(dcHost.center[1] - 3)]
  landmarks.push({
    id: 'datacenter', name: '城市大数据中心', en: 'City Data Center', layer: 'network', district: dcHost.id, pos: dcPos, height: 0.9,
    tag: '城市大脑', desc: '平台演示节点：汇聚全域感知数据的城市运行中枢（没有对应的真实 POI，不参与高德校准）。',
    metrics: [{ label: '接入设备', value: `${Math.round(20000 + rand() * 30000).toLocaleString('en-US')} 台` }, { label: '日处理数据', value: `${r1(20 + rand() * 40)} TB` }],
  })

  /* ---------- 5b. 演示数据 ---------- */
  const subs = points
    .concat(polys.map((p) => ({ ...p, at: ringCentroid(p.outer[0]) })))
    .filter((p) => p.tags.power === 'substation')
    .map((p) => ({ p, pos: S(p.at), kv: Math.max(0, ...String(p.tags.voltage ?? '').split(';').map((v) => Number(v) / 1000).filter(Number.isFinite)) }))
    .filter((s) => near(s.pos, 1) && s.kv >= 35)
    .sort((a, b) => b.kv - a.kv || a.p.id.localeCompare(b.p.id))
  const energyNodes = []
  for (const s of subs) {
    if (energyNodes.length >= 7) break
    if (energyNodes.some((e) => Math.hypot(e.pos[0] - s.pos[0], e.pos[1] - s.pos[1]) < 12)) continue
    const d = districtAt(s.pos[0], s.pos[1])
    energyNodes.push({ name: s.p.tags.name ?? `${d?.short ?? '城区'} ${s.kv}kV 变电站`, pos: [r1(s.pos[0]), r1(s.pos[1])], load: Math.round(55 + rand() * 30), cap: `${s.kv} kV` })
  }
  for (const d of districts) {
    if (energyNodes.length >= 5) break
    if (energyNodes.some((e) => Math.hypot(e.pos[0] - d.center[0], e.pos[1] - d.center[1]) < 15)) continue
    energyNodes.push({ name: `${d.short} 110kV 变电站`, pos: [r1(d.center[0] + 6), r1(d.center[1] + 5)], load: Math.round(55 + rand() * 30), cap: '110 kV' })
  }
  const envStations = districts.map((d) => ({ name: `${d.short}站`, pos: [r1(d.center[0] - 3), r1(d.center[1] + 2)], aqi: Math.round(38 + rand() * 40), pm25: Math.round(18 + rand() * 30) }))
  const flylines = districts.filter((d) => d.id !== dcHost.id).map((d) => ({ from: d.center, to: dcPos, label: `${d.short}政务专网` }))
  const bySize = [...districts].reverse()
  const odFlows = []
  for (let i = 0; i < bySize.length && odFlows.length < 9; i++) {
    for (let j = i + 1; j < bySize.length && odFlows.length < 9; j++) {
      const [a, b] = rand() < 0.5 ? [bySize[i], bySize[j]] : [bySize[j], bySize[i]]
      odFlows.push({ from: a.center, to: b.center, label: `${a.short} → ${b.short}`, volume: r1(3 + rand() * 6) })
    }
  }
  const events = makeEvents({ roads: roadOut, landmarks, districts, areas, rivers: riverOut, rand })

  // 顶栏指标：常住人口取各片区人口之和，在途车辆按东昌府区的比例（每万人约 170 辆）
  const popSum = r1(districts.reduce((a, d) => a + Number.parseFloat(d.population), 0))
  const demoMetrics = { population: popSum, vehicles: Math.round(popSum * 170) }

  /* ---------- 镜头 ---------- */
  const ms = stats(main.cells)
  const R = Math.max(40, Math.min(extent, Math.max(2.2 * ms.sx, 2.2 * ms.sz)))
  const home = { pos: [r1(ms.mx), Math.round(1.7 * R), r1(ms.mz + 2.4 * R)], target: [r1(ms.mx), 0, r1(ms.mz)] }
  const bb = bbox(bnd.flat())
  const Rb = Math.max(bb.maxX - bb.minX, bb.maxZ - bb.minZ) / 2
  const bcx = (bb.minX + bb.maxX) / 2
  const bcz = (bb.minZ + bb.maxZ) / 2
  const overview = { pos: [r1(bcx), Math.round(1.75 * Rb), r1(bcz + 2.2 * Rb)], target: [r1(bcx), 0, r1(bcz)] }

  /* ---------- 文字 ---------- */
  const top = (arr, n) => [...new Set(arr.filter((s) => s && !/^(水面|道路|河道|运河)$/.test(s)))].slice(0, n)
  const waterNames = top([...areas.map((a) => a.name), ...riverOut.map((r) => r.name)], 3)
  const roadNames = top(roadOut.filter((r) => r.cls !== 'ring').map((r) => r.name), 3)
  const ringNames = top(roadOut.filter((r) => r.cls === 'ring').map((r) => r.name), 1)
  const tourNames = top(landmarks.filter((l) => l.layer === 'tourism').map((l) => l.name), 3)
  const layerText = {
    ...(waterNames.length && { terrain: `${waterNames.join('、')}真实岸线与城市地面网格` }),
    ...(roadNames.length && { roads: `${roadNames.join('、')}等主次干道${ringNames.length ? `与${ringNames[0]}` : ''}` }),
    ...(tourNames.length && { tourism: `${tourNames.join('、')}等景区与客流热力` }),
  }
  const cs = cityShort(meta.city)
  const name = meta.name
  const city = {
    format: 1,
    id: meta.id,
    name,
    city: meta.city,
    province: meta.province ?? '',
    adcode: meta.adcode,
    brand: {
      title: `${cs} · ${name}智慧城市三维可视化平台`,
      short: `${cs} · ${name}`,
      en: `${(meta.en || meta.id).toUpperCase().replace(/-/g, ' ')} · CITY DIGITAL TWIN`,
    },
    origin,
    metersPerUnit: mpu,
    extent,
    urbanRadius: Math.round(Math.max(40, p95)),
    camera: { home, overview },
    layerText,
    districts,
    landmarks,
    urbanBlobs,
    extraRoads: [],
    art: {},
    demo: { metrics: demoMetrics, energyNodes, envStations, flylines, odFlows, events },
    generated: {
      by: `scripts/build-city.js v${BUILDER_VERSION}`,
      ...(options.generatedAt && { at: options.generatedAt }),
      note: '本文件由脚本生成初稿，之后人工维护（改名称、简介、指标、镜头都在这里）。重新生成只会覆盖 geometry.json。',
    },
  }
  const geometry = {
    format: 1,
    source: {
      note: `${name}地理骨架，由 scripts/build-city.js v${BUILDER_VERSION} 生成：水系、路网取自 OpenStreetMap${osm.source === 'Overture Maps' ? '（经 Overture Maps 发布）' : ''}，区界取自${boundary.crs === 'gcj02' ? '高德行政区划' : ` ${osm.source ?? 'OpenStreetMap'}`}；WGS-84 → GCJ-02 → 以原点为切点的等距圆柱投影 → ÷${mpu} → Douglas-Peucker 抽稀。`,
      osm: '© OpenStreetMap contributors, ODbL',
      ...(options.generatedAt && { generatedAt: options.generatedAt }),
    },
    water: { areas, islands, rivers: riverOut },
    roads: roadOut,
    boundary: bnd.map((r) => simplifyRing(r, 0.3)),
  }
  report.counts = {
    ...report.counts,
    extent,
    districts: districts.length,
    landmarks: landmarks.length,
    waterAreas: areas.length,
    islands: islands.length,
    rivers: riverOut.length,
    roads: roadOut.length,
    urbanBlobs: urbanBlobs.length,
  }
  if (!areas.length && !riverOut.length) warn('范围内没有识别出水系')
  if (landmarks.length < 5) warn(`只找到 ${landmarks.length - 1} 个地标，建议在 city.json 里手工补充`)
  return { city, geometry, report }
}

function nearLine(p, pts, d) {
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1]
    const [bx, bz] = pts[i]
    const dx = bx - ax
    const dz = bz - az
    const L = dx * dx + dz * dz
    const t = L ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / L)) : 0
    if (Math.hypot(ax + t * dx - p[0], az + t * dz - p[1]) < d) return true
  }
  return false
}

/** 演示事件：沿用东昌府区 16 条模板的来源 / 等级分布，名称换成本城市真实的路、地标、片区 */
function makeEvents({ roads, landmarks, districts, areas, rivers, rand }) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  const named = roads.filter((r) => r.name !== '道路')
  const roadA = named.filter((r) => r.cls !== 'ring')
  const at = (r) => {
    const p = r.pts[Math.floor(r.pts.length / 2)]
    return [r1(p[0]), r1(p[1])]
  }
  // 两条路的交叉口：取两条路最接近的一对点
  const cross = () => {
    for (let t = 0; t < 20 && roadA.length > 1; t++) {
      const a = pick(roadA)
      const b = pick(roadA)
      if (a === b || a.name === b.name) continue
      let best = null
      for (const p of a.pts) for (const q of b.pts) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1])
        if (!best || d < best.d) best = { d, p: [r1((p[0] + q[0]) / 2), r1((p[1] + q[1]) / 2)] }
      }
      if (best && best.d < 6) return { text: `${a.name}与${b.name}交叉口`, pos: best.p }
    }
    const r = pick(roads)
    return { text: r.name, pos: at(r) }
  }
  const road = () => {
    const r = pick(named.length ? named : roads)
    return { text: r.name, pos: at(r) }
  }
  const lm = (layer) => {
    const list = landmarks.filter((l) => (!layer || l.layer === layer) && l.id !== 'datacenter')
    const l = pick(list.length ? list : landmarks)
    return { text: l.name, pos: [r1(l.pos[0] + 1), r1(l.pos[1] + 1)] }
  }
  const dist = (style) => {
    const list = districts.filter((d) => !style || d.style === style)
    const d = pick(list.length ? list : districts)
    return { text: d.name, short: d.short, pos: [r1(d.center[0] + (rand() - 0.5) * 8), r1(d.center[1] + (rand() - 0.5) * 8)] }
  }
  const water = () => {
    const w = areas[0] ? { text: areas[0].name, ring: areas[0].ring } : rivers[0] ? { text: rivers[0].name, ring: rivers[0].pts } : null
    if (!w) return { text: '城区水体', pos: dist().pos }
    const p = w.ring[Math.floor(w.ring.length / 3)]
    return { text: w.text === '水面' ? '城区水体' : w.text, pos: [r1(p[0]), r1(p[1])] }
  }
  const T = [
    ['info', 'traffic', () => { const c = cross(); return [`${c.text}信号配时已自动优化`, c.pos] }],
    ['warn', 'tourism', () => { const l = lm('tourism'); return [`${l.text}瞬时客流接近承载上限 85%，已启动限流预案`, l.pos] }],
    ['info', 'tourism', () => { const l = lm('tourism'); return [`${l.text}周边接驳车加密至 5 分钟一班`, l.pos] }],
    ['bad', 'security', () => { const r = road(); return [`${r.text} K3+200 监控点位离线`, r.pos] }],
    ['info', 'environment', () => { const w = water(); return [`${w.text}水质监测：Ⅲ 类，溶解氧正常`, w.pos] }],
    ['warn', 'environment', () => { const d = dist('industrial'); return [`${d.short}监测点 PM2.5 短时升高，已推送洒水作业`, d.pos] }],
    ['warn', 'energy', () => { const d = dist(); return [`${d.short}供热管网压力波动，运维已派单`, d.pos] }],
    ['info', 'network', () => { const d = dist('cbd'); return [`${d.short} 5G 基站扩容完成，新增 12 个扇区`, d.pos] }],
    ['info', 'medical', () => { const l = lm('buildings'); return [`${l.text}周边急救车 3 台在途，平均响应 7.4 分钟`, l.pos] }],
    ['bad', 'traffic', () => { const r = road(); return [`${r.text}发生轻微追尾，交警 6 分钟到场`, r.pos] }],
    ['info', 'traffic', () => { const l = lm('traffic'); return [`${l.text}到发客流平稳，出租车蓄车区余位 64`, l.pos] }],
    ['info', 'security', () => { const d = dist('commercial'); return [`${d.short}夜间巡防路线已更新，增派 2 组`, d.pos] }],
    ['info', 'energy', () => { const d = dist(); return [`${d.short}光伏电站今日发电 12.6 MWh`, d.pos] }],
    ['warn', '12345', () => { const d = dist(); return [`12345 热线：${d.short}居民反映夜间施工噪声`, d.pos] }],
    ['bad', 'environment', () => { const w = water(); return [`${w.text}排口在线监测 COD 超标，已通知生态环境部门`, w.pos] }],
    ['info', 'traffic', () => { const c = cross(); return [`${c.text}早高峰通行效率提升 12%`, c.pos] }],
  ]
  return T.map(([level, source, f]) => {
    const [text, pos] = f()
    return { level, source, text, pos }
  })
}
