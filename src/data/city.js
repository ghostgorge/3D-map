/**
 * 三维底座数据：城市包（cities/<id>/，见 docs/CITY-PACKAGE.md）+ 与城市无关的生成器。
 *
 * 坐标系：Three.js 右手系，XZ 为地面，Y 轴向上。
 *   原点 (0,0) = 城市包 origin（东昌府区为光岳楼）
 *   -Z = 正北     +Z = 正南     +X = 正东     -X = 正西
 *   1 单位 = city.metersPerUnit 米（默认 50），场景范围 ±city.extent 单位
 *
 * 城市专属的东西（片区、地标、水系、路网、建成区、演示点位）全部来自城市包；
 * 本文件只保留通用部分：几何工具、图层目录、建筑 / 管线 / 人口 / 监控点位的生成规则。
 * 换城市不需要改这个文件 —— 如果需要，说明还有耦合没拆干净。
 */

import { CITY_GEO, CITY_PKG } from './cityPackage.js'

export { CITY_GEO, CITY_PKG }

/** 水面（带岛屿挖洞）、岛屿、河道，见 geometry.json 的 water */
export const WATER = CITY_GEO.water
/** 行政区界（场景坐标），没有时为空数组 */
export const BOUNDARY = CITY_GEO.boundary ?? []

/* ------------------------------------------------------------------ *
 * 几何工具 —— 供本模块与各图层共用
 * ------------------------------------------------------------------ */

/** 多边形环的包围盒，用于点包含判断的快速排除 */
export function ringBBox(ring) {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of ring) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minX, maxX, minZ, maxZ }
}

/** 射线法判断点是否在多边形环内 */
export function pointInRing(x, z, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

const ISLANDS = new Map(WATER.islands.map((i) => [i.id, { ...i, box: ringBBox(i.ring) }]))
const AREAS = WATER.areas.map((a) => ({ ...a, box: ringBBox(a.ring), isl: (a.islands ?? []).map((id) => ISLANDS.get(id)) }))
const inBox = (x, z, b) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ
const ANCIENT = CITY_PKG.art.ancientCity ? ISLANDS.get(CITY_PKG.art.ancientCity.island) : null

export const CITY = {
  id: CITY_PKG.id,
  name: CITY_PKG.name,
  metersPerUnit: CITY_PKG.metersPerUnit,
  extent: CITY_PKG.extent, // 半径，单位
  /** 场景原点对应的真实经纬度（GCJ-02），与 src/gis/projection.js 的 ORIGIN 一致 */
  origin: { lng: CITY_PKG.origin.lng, lat: CITY_PKG.origin.lat },
  /** 古城类专属美术的岛（art.ancientCity）：外接矩形与中心；没有时为 null */
  island: ANCIENT ? { ...ANCIENT.box, center: CITY_PKG.art.ancientCity.center ?? [0, 0] } : null,
  camera: CITY_PKG.camera,
}

/** 点是否落在水面上（扣除水面里的岛屿） */
export function inWater(x, z) {
  for (const a of AREAS) {
    if (!inBox(x, z, a.box) || !pointInRing(x, z, a.ring)) continue
    if (a.isl.some((i) => inBox(x, z, i.box) && pointInRing(x, z, i.ring))) continue
    return true
  }
  return false
}

/** 点所在的岛屿（没有返回 null） */
export function islandAt(x, z) {
  for (const i of ISLANDS.values()) if (inBox(x, z, i.box) && pointInRing(x, z, i.ring)) return i
  return null
}

/** 点是否在某个岛上 */
export function inIsland(x, z, id) {
  const i = ISLANDS.get(id)
  return !!i && inBox(x, z, i.box) && pointInRing(x, z, i.ring)
}

/* ------------------------------------------------------------------ *
 * 确定性伪随机（保证每次刷新城市形态一致）
 * ------------------------------------------------------------------ */
export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* ------------------------------------------------------------------ *
 * 图层分组 —— 让 13 个图层在侧栏里仍然可读
 * ------------------------------------------------------------------ */
export const LAYER_GROUPS = [
  { id: 'base', name: '基础底座', en: 'BASE' },
  { id: 'ops', name: '城市运行', en: 'OPERATIONS' },
  { id: 'analysis', name: '专题分析', en: 'ANALYTICS' },
]

/* ------------------------------------------------------------------ *
 * 图层定义 —— 功能模块（可叠加显隐）
 * ------------------------------------------------------------------ */
export const LAYERS = [
  {
    id: 'terrain',
    name: '地形水系',
    icon: '◈',
    color: '#2ea7ff',
    group: 'base',
    desc: '真实水系岸线、河道与城市地面网格',
    always: true,
  },
  {
    id: 'gis',
    name: '行政区划 GIS',
    icon: '⬢',
    color: '#00e5ff',
    group: 'base',
    desc: '高德真实区界与街道/镇边界，还原城市实际形态',
  },
  {
    id: 'roads',
    name: '城市路网',
    icon: '⊞',
    color: '#3fd0ff',
    group: 'base',
    desc: '主次干道与外环快速路',
  },
  {
    id: 'buildings',
    name: '建筑楼宇',
    icon: '▤',
    color: '#4ea8ff',
    group: 'ops',
    desc: '全区建筑白模，按片区分色分层，可点选单体',
  },
  {
    id: 'traffic',
    name: '交通流量',
    icon: '➤',
    color: '#ffd35c',
    group: 'ops',
    desc: '实时车流粒子、路段拥堵指数与流向',
  },
  {
    id: 'tourism',
    name: '文旅景区',
    icon: '★',
    color: '#ff8a4c',
    group: 'ops',
    desc: 'A 级景区、文保单位与客流热力',
  },
  {
    id: 'security',
    name: '公共安防',
    icon: '◉',
    color: '#39f0c3',
    group: 'ops',
    desc: '视频监控点位、覆盖视锥与警情雷达扫描',
  },
  {
    id: 'incidents',
    name: '事件处置',
    icon: '⚠',
    color: '#ff5c7a',
    group: 'ops',
    desc: '未办结告警的三维标记，颜色表示处置环节，点击进入工单',
  },
  {
    id: 'energy',
    name: '能源管网',
    icon: '⚡',
    color: '#b48cff',
    group: 'ops',
    desc: '变电站、供热管网与楼宇能耗柱状图',
  },
  {
    id: 'environment',
    name: '生态环境',
    icon: '❋',
    color: '#7dffb0',
    group: 'ops',
    desc: '空气质量微站、湖体水质与大气粒子层',
  },
  {
    id: 'network',
    name: '数据链路',
    icon: '◇',
    color: '#00e5ff',
    group: 'ops',
    desc: '政务专网飞线、5G 基站与数据中心枢纽',
  },

  /* ---------------- 专题分析 ---------------- */
  {
    id: 'underground',
    name: '地下管线',
    icon: '⌇',
    color: '#ff6bd6',
    group: 'analysis',
    desc: '给水/排水/燃气/热力/电力/通信六大管网剖面',
    hint: '开启后地面转为半透明，可俯视地下管廊',
  },
  {
    id: 'energyHeat',
    name: '能耗综合',
    icon: '▦',
    color: '#ffb454',
    group: 'analysis',
    desc: '楼宇能耗强度着色 + 片区能耗总量柱体',
    hint: '开启后建筑改按能耗强度配色',
  },
  {
    id: 'population',
    name: '人口密度',
    icon: '☷',
    color: '#ff5c7a',
    group: 'analysis',
    desc: '250m 网格常住人口密度热力体',
  },
  {
    id: 'trafficOD',
    name: '交通流动',
    icon: '⇄',
    color: '#ffd35c',
    group: 'analysis',
    desc: '主要枢纽间的通勤 OD 流向与潮汐强度',
  },
]

// 城市包可以改写图层说明（例如写上本地的河湖、路名）
for (const l of LAYERS) if (CITY_PKG.layerText[l.id]) l.desc = CITY_PKG.layerText[l.id]

/* ------------------------------------------------------------------ *
 * 片区（层级 2）—— 点击进入，相机聚焦
 *
 * 片区范围按东昌府区真实功能组团划定，坐标全部相对光岳楼。
 * ⚠ 数组顺序即"归属优先级"：建筑与人口网格按此顺序取第一个命中的片区，
 *   所以范围小、语义强的片区（古城、湖滨、大学城）必须排在大范围片区之前。
 * ------------------------------------------------------------------ */
export const DISTRICTS = CITY_PKG.districts

export const DISTRICT_MAP = Object.fromEntries(DISTRICTS.map((d) => [d.id, d]))

/** 按归属优先级找出坐标所在片区（数组序即优先级） */
export function districtAt(x, z) {
  for (const d of DISTRICTS) {
    const b = d.bounds
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return d
  }
  return null
}

/* ------------------------------------------------------------------ *
 * 地标 POI（层级 3）
 *
 * pos 为高德 PlaceSearch 实测经纬度投影所得，误差在数十米量级。
 * 唯一例外是 datacenter —— 城市大数据中心是平台演示节点，
 * 没有对应的公开 POI，按开发区实际选址意向就近摆放。
 * ------------------------------------------------------------------ */
export const LANDMARKS = CITY_PKG.landmarks

/* ------------------------------------------------------------------ *
 * 路网 = 真实主次干道 + 古城四关大街
 *
 * ROADS_GEO 是 OSM 实测折线；四关大街在真实路网里被拆成很多条巷道，
 * 单独按古城岛轮廓补一组跨湖引堤，让"四门通四关"的形制读得出来。
 * ------------------------------------------------------------------ */
// 城市包里的 extraRoads：真实路网之外补画的街道（如东昌府区古城的四关大街）
export const ROADS = [...CITY_GEO.roads, ...CITY_PKG.extraRoads]

/* ------------------------------------------------------------------ *
 * 建成区掩膜
 *
 * 东昌府区不是铺满 16km × 16km 的连续城市：主城区是一个偏东北的椭圆，
 * 高铁新区、侯营、许营是与主城区之间隔着农田的独立组团。
 * 建筑与人口密度都乘上这个掩膜，城市轮廓才不会糊成一整块。
 * ------------------------------------------------------------------ */
export const URBAN_BLOBS = CITY_PKG.urbanBlobs

/** 建成度 0~1：组团中心为 1，边缘线性收敛到 0 */
export function urbanFactor(x, z) {
  let m = 0
  for (const b of URBAN_BLOBS) {
    const d = Math.hypot((x - b.x) / b.rx, (z - b.z) / b.rz)
    if (d < 1) m = Math.max(m, b.w * Math.min(1, (1 - d) * 3.4))
  }
  return m
}

/* ------------------------------------------------------------------ *
 * 道路空间索引
 *
 * 真实路网有 70 条折线、300+ 线段，建筑生成要做近 8 万次"离路多远"的判断。
 * 逐条线性扫描是 2400 万次距离计算，这里用均匀网格把候选段裁到个位数。
 * 插入时把线段包围盒外扩 4 单位，保证查询点所在格子一定覆盖了它附近的段。
 * ------------------------------------------------------------------ */
const SEG_CELL = 8
let _roadIndex = null

function roadIndex() {
  if (_roadIndex) return _roadIndex
  const grid = new Map()
  for (const road of ROADS) {
    const half = road.w / 2
    for (let i = 0; i < road.pts.length - 1; i++) {
      const [ax, az] = road.pts[i]
      const [bx, bz] = road.pts[i + 1]
      const seg = { ax, az, bx, bz, half }
      const c0 = Math.floor((Math.min(ax, bx) - 4) / SEG_CELL)
      const c1 = Math.floor((Math.max(ax, bx) + 4) / SEG_CELL)
      const d0 = Math.floor((Math.min(az, bz) - 4) / SEG_CELL)
      const d1 = Math.floor((Math.max(az, bz) + 4) / SEG_CELL)
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = d0; cz <= d1; cz++) {
          const k = cx + ',' + cz
          let arr = grid.get(k)
          if (!arr) grid.set(k, (arr = []))
          arr.push(seg)
        }
      }
    }
  }
  _roadIndex = grid
  return grid
}

function segDist2(x, z, s) {
  const dx = s.bx - s.ax
  const dz = s.bz - s.az
  const len2 = dx * dx + dz * dz
  if (len2 === 0) return (x - s.ax) ** 2 + (z - s.az) ** 2
  let t = ((x - s.ax) * dx + (z - s.az) * dz) / len2
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return (x - (s.ax + t * dx)) ** 2 + (z - (s.az + t * dz)) ** 2
}

/** 点是否落在道路红线内（pad 为额外退让） */
export function nearRoad(x, z, pad) {
  const segs = roadIndex().get(Math.floor(x / SEG_CELL) + ',' + Math.floor(z / SEG_CELL))
  if (!segs) return false
  for (const s of segs) {
    const half = s.half + pad
    if (segDist2(x, z, s) < half * half) return true
  }
  return false
}

/** 河道线段的网格索引（与路网同理；外扩 4 单位，pad ≤ 4 时结果与逐段扫描一致） */
let _riverIndex = null
function riverIndex() {
  if (_riverIndex) return _riverIndex
  const grid = new Map()
  for (const r of WATER.rivers) {
    const line = r.pts
    for (let i = 0; i < line.length - 1; i++) {
      const s = { ax: line[i][0], az: line[i][1], bx: line[i + 1][0], bz: line[i + 1][1] }
      const c0 = Math.floor((Math.min(s.ax, s.bx) - 4) / SEG_CELL)
      const c1 = Math.floor((Math.max(s.ax, s.bx) + 4) / SEG_CELL)
      const d0 = Math.floor((Math.min(s.az, s.bz) - 4) / SEG_CELL)
      const d1 = Math.floor((Math.max(s.az, s.bz) + 4) / SEG_CELL)
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = d0; cz <= d1; cz++) {
          const k = cx + ',' + cz
          let arr = grid.get(k)
          if (!arr) grid.set(k, (arr = []))
          arr.push(s)
        }
      }
    }
  }
  _riverIndex = grid
  return grid
}

/** 点是否紧邻河道（pad ≤ 4） */
export function nearRiver(x, z, pad) {
  const segs = riverIndex().get(Math.floor(x / SEG_CELL) + ',' + Math.floor(z / SEG_CELL))
  if (!segs) return false
  const pad2 = pad * pad
  for (const s of segs) if (segDist2(x, z, s) < pad2) return true
  return false
}

/* ------------------------------------------------------------------ *
 * 建筑生成
 * ------------------------------------------------------------------ */

const USES = {
  heritage: ['文保建筑', '民俗客栈', '非遗工坊', '商铺'],
  resort: ['酒店', '文化场馆', '游客中心', '滨湖住宅'],
  cbd: ['总部办公', '研发中心', '科技园', '商务公寓'],
  commercial: ['商业综合体', '写字楼', '酒店', '商住楼'],
  campus: ['教学楼', '实验楼', '学生公寓', '医疗建筑'],
  hub: ['交通场站', '物流仓储', '站前商贸', '安置社区'],
  industrial: ['标准厂房', '仓储', '动力站房', '园区配套'],
}

/** 各风格的地块尺度：古城肌理细密(~25m)，产业区地块大(~68m) */
const STEP = {
  heritage: 0.5,
  resort: 1.05,
  commercial: 0.9,
  cbd: 0.95,
  campus: 1.0,
  hub: 1.05,
  industrial: 1.35,
}

const EXCLUSIVE = DISTRICTS.filter((d) => d.exclusiveArea).map((d) => d.exclusiveArea)

let _buildingCache = null

/**
 * 生成全区建筑白模数据（结果缓存，场景与侧栏统计共用同一份）。
 * 结果按 district 分组，供 InstancedMesh 分批渲染。
 */
export function generateBuildings() {
  if (_buildingCache) return _buildingCache
  const rand = mulberry32(20250815)
  const groups = {}
  const E = CITY.extent

  for (const d of DISTRICTS) {
    const items = []
    const { minX, maxX, minZ, maxZ } = d.bounds
    const step = STEP[d.style] ?? 0.95
    // 片区尺度差异很大（古城 25 单位、南部 330 单位），天际线衰减半径要封顶，
    // 否则大片区会整体判定为"核心"，全部长成高楼。
    const spread = Math.min(90, Math.max(maxX - minX, maxZ - minZ) / 2)
    const [hMin, hMax] = d.heightRange

    for (let x = minX; x <= maxX; x += step) {
      for (let z = minZ; z <= maxZ; z += step) {
        const jx = x + (rand() - 0.5) * step * 0.55
        const jz = z + (rand() - 0.5) * step * 0.55

        // 重叠区归高优先级片区所有
        if (districtAt(jx, jz) !== d) continue
        if (Math.abs(jx) > E || Math.abs(jz) > E) continue

        const urban = urbanFactor(jx, jz)
        if (urban <= 0) continue
        if (rand() > d.density * urban) continue

        // exclusiveArea：该片区的建筑只能落在指定岛上，其他片区的建筑不能落在这些岛上（如古城）
        if (d.exclusiveArea) {
          if (!inIsland(jx, jz, d.exclusiveArea)) continue
        } else if (EXCLUSIVE.some((id) => inIsland(jx, jz, id))) continue

        if (inWater(jx, jz)) continue
        if (nearRoad(jx, jz, 0.45)) continue
        if (nearRiver(jx, jz, 1.4)) continue

        // 高度：越靠近片区中心越高（形成天际线），再乘建成度
        const distToCore = Math.hypot(jx - d.center[0], jz - d.center[1])
        const coreFactor = Math.max(0, 1 - distToCore / spread)
        const noise = rand()
        const h = (hMin + (hMax - hMin) * (coreFactor ** 1.6 * 0.62 + noise ** 2.4 * 0.38)) * (0.55 + urban * 0.45)

        const w = step * (0.42 + rand() * 0.38)
        const dep = step * (0.42 + rand() * 0.38)

        items.push({
          x: jx,
          z: jz,
          w,
          d: dep,
          h,
          rot: d.style === 'heritage' ? 0 : (rand() - 0.5) * 0.22,
          use: USES[d.style][(rand() * USES[d.style].length) | 0],
          floors: Math.max(1, Math.round((h * CITY.metersPerUnit) / 3.2)),
          energy: +(h * 180 + rand() * 120).toFixed(0),
          occupancy: +(55 + rand() * 44).toFixed(1),
        })
      }
    }
    groups[d.id] = items
  }
  _buildingCache = groups
  return groups
}

/** 全区建筑总数 */
export function buildingTotal() {
  const g = generateBuildings()
  return Object.values(g).reduce((s, arr) => s + arr.length, 0)
}

/* ------------------------------------------------------------------ *
 * 折线工具
 * ------------------------------------------------------------------ */

function polylineLen(pts) {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  return s
}

/** 按弧长在折线上等距取点（真实路网是多段折线，不能只在首尾之间插值） */
function walkPolyline(pts, spacing) {
  const out = []
  let carry = 0
  out.push([pts[0][0], pts[0][1]])
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1]
    const [bx, bz] = pts[i]
    const seg = Math.hypot(bx - ax, bz - az)
    if (seg === 0) continue
    let t = spacing - carry
    while (t <= seg) {
      out.push([ax + ((bx - ax) * t) / seg, az + ((bz - az) * t) / seg])
      t += spacing
    }
    carry = (carry + seg) % spacing
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 安防监控点位
 * ------------------------------------------------------------------ */
export function generateCameras() {
  const rand = mulberry32(90210)
  const out = []
  for (const road of ROADS) {
    if (road.cls === 'secondary') continue
    for (const [x, z] of walkPolyline(road.pts, 18)) {
      if (inWater(x, z)) continue
      if (Math.abs(x) > CITY.extent || Math.abs(z) > CITY.extent) continue
      if (urbanFactor(x, z) < 0.25) continue // 农田路段不布点
      out.push({
        x,
        z,
        yaw: rand() * Math.PI * 2,
        online: rand() > 0.06,
        type: rand() > 0.7 ? '球机' : '枪机',
        road: road.name,
      })
    }
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 数据链路飞线（数据中心 → 各枢纽）
 * ------------------------------------------------------------------ */
export const FLYLINES = CITY_PKG.demo.flylines

/* ------------------------------------------------------------------ *
 * 能源站点
 * ------------------------------------------------------------------ */
export const ENERGY_NODES = CITY_PKG.demo.energyNodes

/* ------------------------------------------------------------------ *
 * 地下管线
 * 六大市政管网沿道路敷设，各自有规范化的埋深与管径。
 * 埋深取《城市工程管线综合规划规范》GB50289 的常见值。
 * ------------------------------------------------------------------ */
export const PIPE_TYPES = [
  { id: 'water', name: '给水管', color: '#2ea7ff', depth: 1.2, radius: 0.5, spec: 'DN300~DN800' },
  { id: 'sewage', name: '排水管', color: '#8a6b3d', depth: 2.6, radius: 0.8, spec: 'DN400~DN1200' },
  { id: 'gas', name: '燃气管', color: '#ffd35c', depth: 1.0, radius: 0.35, spec: 'DN200~DN500' },
  { id: 'heat', name: '热力管', color: '#ff6b3d', depth: 1.6, radius: 0.6, spec: 'DN400~DN800' },
  { id: 'power', name: '电力电缆', color: '#b48cff', depth: 0.8, radius: 0.3, spec: '10kV / 110kV' },
  { id: 'comm', name: '通信光缆', color: '#39f0c3', depth: 0.6, radius: 0.25, spec: '144~288 芯' },
]

/**
 * 竖向夸张系数（地下部分）。
 *
 * 真实埋深只有 0.6~2.6 米，换算到场景里是 0.012~0.052 个单位 ——
 * 在 16km 尺度下六种管线会糊成一条线，完全读不出分层。
 * 与建筑的 VE 同理，这里把埋深放大 10 倍来还原"管线综合"的层次感。
 * 详情卡与图例里显示的埋深仍是真实值，不受此系数影响。
 */
export const DEPTH_EXAGGERATION = 10

/** 管径夸张系数，理由同上 */
const RADIUS_EXAGGERATION = 4

/**
 * 沿主要道路生成管线走向。
 * 每种管线在道路横断面上占一条位置（横向错开），符合管线综合的排布逻辑。
 * 真实路网是多段折线，横向偏移必须逐点按局部切线算，不能只用首尾方向。
 */
export function generatePipes() {
  const out = []
  const trunk = ROADS.filter((r) => r.cls === 'arterial' || r.cls === 'ring')

  PIPE_TYPES.forEach((type, ti) => {
    // 横断面上从道路中心向外错开，避免管线重叠
    const offset = (ti - (PIPE_TYPES.length - 1) / 2) * 0.34

    for (const road of trunk) {
      // 电力和通信只走主干道，不上外环（贴合实际敷设习惯）
      if ((type.id === 'power' || type.id === 'comm') && road.cls === 'ring') continue

      const pts = road.pts.map(([x, z], i) => {
        const prev = road.pts[Math.max(0, i - 1)]
        const next = road.pts[Math.min(road.pts.length - 1, i + 1)]
        const dx = next[0] - prev[0]
        const dz = next[1] - prev[1]
        const l = Math.hypot(dx, dz) || 1
        return [x + (-dz / l) * offset, z + (dx / l) * offset]
      })

      out.push({
        type: type.id,
        road: road.name,
        pts,
        // 埋深：真实米 → 场景单位(/50)，再乘竖向夸张系数
        y: -(type.depth / CITY.metersPerUnit) * DEPTH_EXAGGERATION,
        realDepth: type.depth,
        color: type.color,
        radius: (type.radius / CITY.metersPerUnit) * RADIUS_EXAGGERATION,
      })
    }
  })

  return out
}

/** 地下检查井 / 阀门井节点 */
export function generateManholes() {
  const rand = mulberry32(5150)
  const out = []
  const trunk = ROADS.filter((r) => r.cls === 'arterial')
  for (const road of trunk) {
    if (polylineLen(road.pts) < 4) continue
    for (const [x, z] of walkPolyline(road.pts, 22)) {
      if (Math.abs(x) > CITY.extent || Math.abs(z) > CITY.extent) continue
      if (inWater(x, z)) continue
      out.push({
        x,
        z,
        type: PIPE_TYPES[(rand() * PIPE_TYPES.length) | 0],
        status: rand() > 0.05 ? 'ok' : 'alert',
      })
    }
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 人口密度网格
 * 250m × 250m（= 5 场景单位）网格，密度由片区基准 × 建成度合成。
 * ------------------------------------------------------------------ */
export function generatePopulationGrid() {
  const rand = mulberry32(60607)
  const cell = 5 // 5 单位 = 250m
  const cells = []
  let max = 0


  for (let x = -CITY.extent; x < CITY.extent; x += cell) {
    for (let z = -CITY.extent; z < CITY.extent; z += cell) {
      const cx = x + cell / 2
      const cz = z + cell / 2

      const district = districtAt(cx, cz)
      if (!district) continue
      const base = district.popBase ?? 5000 // 片区人口密度基准（人/km²），来自城市包

      // 湖面上不住人
      if (inWater(cx, cz)) continue
      const urban = urbanFactor(cx, cz)
      if (urban <= 0.05) continue

      // 越靠近片区核心密度越高，再乘建成度并叠加随机扰动
      const dc = Math.hypot(cx - district.center[0], cz - district.center[1])
      const falloff = Math.exp(-(dc * dc) / (2 * 46 * 46))
      const density = Math.round(base * (0.42 + falloff * 0.78) * urban * (0.8 + rand() * 0.45))
      if (density < 200) continue

      max = Math.max(max, density)
      cells.push({ x: cx, z: cz, density, district: district.id })
    }
  }

  return { cells, max, cellSize: cell }
}

/* ------------------------------------------------------------------ *
 * 通勤 OD 流向
 * 早高峰主导方向：居住组团 → 就业组团
 * ------------------------------------------------------------------ */
export const OD_FLOWS = CITY_PKG.demo.odFlows

/* ------------------------------------------------------------------ *
 * 环境微站
 * ------------------------------------------------------------------ */
export const ENV_STATIONS = CITY_PKG.demo.envStations
