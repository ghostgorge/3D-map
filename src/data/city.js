/**
 * 聊城市 · 东昌府区 三维底座数据
 *
 * 坐标系：Three.js 右手系，XZ 为地面，Y 轴向上。
 *   原点 (0,0) = 光岳楼（GCJ-02 115.969858, 36.444224）
 *   -Z = 正北     +Z = 正南     +X = 正东     -X = 正西
 *   1 单位 = 50 米，场景范围 ±160 单位 ≈ 16km × 16km
 *
 * 地理骨架不再是程序化的对称布局，而是从真实 GIS 数据推导：
 * 东昌湖岸线、古城岛轮廓、古运河与徒骇河走向、以及全部主次干道，
 * 均取自 OpenStreetMap 实测几何（见 ./geometry.js 的处理链说明）；
 * 地标点位取自高德 PlaceSearch 实测经纬度。
 *
 * 因此本文件里的坐标都有地理含义，请勿为了"看起来对称"而手工挪动。
 * 城市实际形态是：古城与东昌湖偏在城区西侧，现代城区向东、向北大幅扩张，
 * 徒骇河自西南向东北掠过城区东南，古运河自北向南穿城东而过。
 */

import { ANCIENT_RING, CANAL, LAKE_ISLETS, LAKE_RING, ROADS_GEO, TUHAI } from './geometry.js'

export { ANCIENT_RING, CANAL, LAKE_ISLETS, LAKE_RING, TUHAI }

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

const LAKE_BOX = ringBBox(LAKE_RING)
const ISLAND_BOX = ringBBox(ANCIENT_RING)

export const CITY = {
  metersPerUnit: 50,
  extent: 160, // 半径，单位
  /** 场景原点对应的真实经纬度（GCJ-02），与 src/gis/projection.js 的 ORIGIN 一致 */
  origin: { lng: 115.969858, lat: 36.444224 },
  /** 古城岛外接矩形与中心 —— 真实古城并非以光岳楼为几何中心，略偏西 */
  island: { ...ISLAND_BOX, center: [-0.63, -0.06] },
  /** 东昌湖包围盒。真实湖面向西、向南展开，古城岛偏于湖的东北 */
  lake: LAKE_BOX,
}

/** 点是否落在东昌湖水面上（扣除古城岛与湖心小岛） */
export function inLake(x, z) {
  if (x < LAKE_BOX.minX || x > LAKE_BOX.maxX || z < LAKE_BOX.minZ || z > LAKE_BOX.maxZ) return false
  if (!pointInRing(x, z, LAKE_RING)) return false
  if (pointInRing(x, z, ANCIENT_RING)) return false
  for (const islet of LAKE_ISLETS) if (pointInRing(x, z, islet)) return false
  return true
}

/** 点是否在古城岛上 */
export function inAncientCity(x, z) {
  return pointInRing(x, z, ANCIENT_RING)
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
    desc: '东昌湖真实岸线、京杭大运河、徒骇河与城市地面网格',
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
    desc: '东昌路、柳园路、昌润路等主次干道与外环快速路',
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
    desc: '光岳楼、山陕会馆、铁塔等 A 级景区与客流热力',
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

/* ------------------------------------------------------------------ *
 * 片区（层级 2）—— 点击进入，相机聚焦
 *
 * 片区范围按东昌府区真实功能组团划定，坐标全部相对光岳楼。
 * ⚠ 数组顺序即"归属优先级"：建筑与人口网格按此顺序取第一个命中的片区，
 *   所以范围小、语义强的片区（古城、湖滨、大学城）必须排在大范围片区之前。
 * ------------------------------------------------------------------ */
export const DISTRICTS = [
  {
    id: 'ancient',
    name: '中华水上古城',
    short: '古城核心',
    color: '#ffb454',
    accent: '#ff8a4c',
    center: [-0.6, 0],
    focus: { pos: [-0.6, 24, 32], target: [-0.6, 2, 0] },
    bounds: { minX: -13.2, maxX: 12, minZ: -12.1, maxZ: 12 },
    heightRange: [0.18, 0.5],
    density: 0.92,
    style: 'heritage',
    area: '1.0 km²',
    population: '1.2 万',
    intro:
      '国内唯一"湖中有城、城中有湖"的方形古城，1.26km × 1.20km 的方岛浮于东昌湖东北，光岳楼居其正中，四条大街直通东南西北四关。',
    metrics: [
      { label: '日均客流', value: 3.8, unit: '万人次', max: 6 },
      { label: '文保单位', value: 27, unit: '处', max: 40 },
      { label: '业态商户', value: 612, unit: '家', max: 900 },
      { label: '游客满意度', value: 96.2, unit: '%', max: 100 },
    ],
  },
  {
    id: 'lakeside',
    name: '东昌湖滨文旅带',
    short: '湖滨文旅',
    color: '#3fd0ff',
    accent: '#2ea7ff',
    center: [-12, 8],
    focus: { pos: [-12, 64, 96], target: [-12, 2, 8] },
    bounds: { minX: -42, maxX: 17, minZ: -42, maxZ: 70 },
    heightRange: [0.3, 1.6],
    density: 0.5,
    style: 'resort',
    area: '9.8 km²',
    population: '11.6 万',
    intro:
      '环东昌湖布局的滨水公园、酒店与演艺集群。湖面向西、向南展开，水城明珠大剧场踞西岸，东北接古城，东侧隔湖与古运河文化带相望。',
    metrics: [
      { label: '水域面积', value: 6.3, unit: 'km²', max: 8 },
      { label: '水质指数', value: 88, unit: 'WQI', max: 100 },
      { label: '滨湖绿道', value: 21.6, unit: 'km', max: 30 },
      { label: '年游客量', value: 780, unit: '万人次', max: 1000 },
    ],
  },
  {
    id: 'campus',
    name: '大学科教文体区',
    short: '大学科教',
    color: '#39f0c3',
    accent: '#7dffb0',
    center: [58, 34],
    focus: { pos: [58, 58, 112], target: [58, 2, 34] },
    bounds: { minX: 17, maxX: 105, minZ: 14, maxZ: 70 },
    heightRange: [0.5, 2.2],
    density: 0.58,
    style: 'campus',
    area: '14.2 km²',
    population: '18.4 万',
    intro: '湖南路沿线以聊城大学东、西校区为核心的科教组团，东接市体育公园，配套医疗与青年人才社区。',
    metrics: [
      { label: '在校师生', value: 6.2, unit: '万人', max: 8 },
      { label: '科研平台', value: 74, unit: '个', max: 100 },
      { label: '绿化覆盖率', value: 46.8, unit: '%', max: 60 },
      { label: '床位数', value: 4200, unit: '张', max: 6000 },
    ],
  },
  {
    id: 'oldtown',
    name: '运河商务核心区',
    short: '运河商务',
    color: '#b48cff',
    accent: '#d0b0ff',
    center: [32, -22],
    focus: { pos: [32, 58, 54], target: [32, 2, -22] },
    bounds: { minX: 13, maxX: 58, minZ: -58, maxZ: 30 },
    heightRange: [0.7, 3.4],
    density: 0.68,
    style: 'commercial',
    area: '8.6 km²',
    population: '21.3 万',
    intro:
      '古城以东、古运河两岸的商务商业主轴。山陕会馆与铁塔沿运河一线排开，柳园路商圈、市政府与振华商圈分列东西。',
    metrics: [
      { label: '商业体量', value: 218, unit: '万㎡', max: 300 },
      { label: '日均客流', value: 12.6, unit: '万人次', max: 20 },
      { label: '写字楼租金', value: 68, unit: '元/㎡·月', max: 120 },
      { label: '夜经济指数', value: 79, unit: '', max: 100 },
    ],
  },
  {
    id: 'newnorth',
    name: '北部新区',
    short: '北部新区',
    color: '#ff8a4c',
    accent: '#ff6b3d',
    center: [45, -85],
    focus: { pos: [45, 94, 24], target: [45, 2, -85] },
    bounds: { minX: -40, maxX: 140, minZ: -140, maxZ: -58 },
    heightRange: [0.6, 3.0],
    density: 0.6,
    style: 'cbd',
    area: '26.4 km²',
    population: '24.7 万',
    intro: '建设路以北的城市拓展区，万达商圈、京都亿沣广场与聊城职业技术学院构成商住与职教复合组团。',
    metrics: [
      { label: '规上企业', value: 264, unit: '家', max: 400 },
      { label: '楼宇入驻率', value: 81.2, unit: '%', max: 100 },
      { label: '新建住区', value: 96, unit: '个', max: 140 },
      { label: '在校学生', value: 3.1, unit: '万人', max: 5 },
    ],
  },
  {
    id: 'hitech',
    name: '东部高新产业新城',
    short: '东部新城',
    color: '#4ea8ff',
    accent: '#00e5ff',
    center: [115, 0],
    focus: { pos: [196, 80, 12], target: [115, 2, 0] },
    bounds: { minX: 58, maxX: 165, minZ: -58, maxZ: 70 },
    heightRange: [0.8, 5.2],
    density: 0.7,
    style: 'cbd',
    area: '31.5 km²',
    population: '22.1 万',
    intro:
      '中华路、庐山路以东的经济技术开发区与东城街道，集聚高端装备、新材料与数字经济楼宇，当代国际广场为其商务地标。',
    metrics: [
      { label: '规上企业', value: 486, unit: '家', max: 600 },
      { label: '楼宇入驻率', value: 84.5, unit: '%', max: 100 },
      { label: '年产值', value: 962, unit: '亿元', max: 1200 },
      { label: '研发投入', value: 3.4, unit: '%', max: 5 },
    ],
  },
  {
    id: 'south',
    name: '南部先进制造区',
    short: '南部产业',
    color: '#ffd35c',
    accent: '#ffb454',
    center: [35, 92],
    focus: { pos: [35, 92, 194], target: [35, 2, 92] },
    bounds: { minX: -165, maxX: 165, minZ: 70, maxZ: 150 },
    heightRange: [0.3, 1.4],
    density: 0.5,
    style: 'industrial',
    area: '28.7 km²',
    population: '13.5 万',
    intro:
      '松桂大街以南、徒骇河沿线的产业与行政组团，东昌府区行政中心与市人民医院东昌府院区居中，南接南湖与望岳湖生态片区。',
    metrics: [
      { label: '园区企业', value: 312, unit: '家', max: 400 },
      { label: '综合能耗', value: 68, unit: '万吨标煤', max: 100 },
      { label: '安全监测点', value: 1840, unit: '个', max: 2500 },
      { label: '排放达标率', value: 98.7, unit: '%', max: 100 },
    ],
  },
  {
    id: 'westhub',
    name: '西部综合枢纽区',
    short: '西部枢纽',
    color: '#ff5c7a',
    accent: '#ff8aa0',
    center: [-60, 0],
    focus: { pos: [-150, 80, 46], target: [-60, 2, 0] },
    bounds: { minX: -165, maxX: -40, minZ: -75, maxZ: 70 },
    heightRange: [0.4, 2.6],
    density: 0.56,
    style: 'hub',
    area: '21.6 km²',
    population: '9.8 万',
    intro:
      '聊城站与 7.7km 外的聊城西站双站驱动的对外门户。站前街—昌润路承担长途客运与站前商贸，西端高铁新区独立成组团。',
    metrics: [
      { label: '日发送量', value: 4.7, unit: '万人次', max: 8 },
      { label: '公交线路', value: 63, unit: '条', max: 90 },
      { label: '停车泊位', value: 8600, unit: '个', max: 12000 },
      { label: '枢纽准点率', value: 93.5, unit: '%', max: 100 },
    ],
  },
]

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
export const LANDMARKS = [
  {
    id: 'guangyue',
    name: '光岳楼',
    en: 'Guangyue Tower',
    layer: 'tourism',
    district: 'ancient',
    pos: [0, 0],
    height: 0.66, // 33m
    tag: '国保 · 明洪武七年',
    desc: '建于 1374 年，四重檐十字脊过街式楼阁，通高 33 米，是现存最古老最高大的木构楼阁之一，也是本场景的坐标原点。',
    metrics: [
      { label: '通高', value: '33.0 m' },
      { label: '始建', value: '1374 年' },
      { label: '今日客流', value: '8,412 人' },
      { label: '结构监测', value: '正常' },
    ],
  },
  {
    id: 'shanshan',
    name: '山陕会馆',
    en: 'Shanxi-Shaanxi Guild Hall',
    layer: 'tourism',
    district: 'oldtown',
    pos: [19, 11.6],
    height: 0.34,
    tag: '国保 · 清乾隆八年',
    desc: '京杭大运河西岸山陕商人所建，融戏楼、钟鼓楼、大殿于一体，木石雕刻冠绝鲁西。距光岳楼东南约 1.1 km，紧贴古运河。',
    metrics: [
      { label: '占地', value: '3,311 ㎡' },
      { label: '始建', value: '1743 年' },
      { label: '今日客流', value: '2,106 人' },
      { label: '结构监测', value: '正常' },
    ],
  },
  {
    id: 'tieta',
    name: '聊城铁塔',
    en: 'Iron Pagoda',
    layer: 'tourism',
    district: 'oldtown',
    pos: [19.1, -9.8],
    height: 0.31,
    tag: '国保 · 宋代',
    desc: '通高 15.8 米的十三级八角楼阁式铁塔，为山东现存最早铁石建筑之一，位于东关运河西岸的铁塔文化园内。',
    metrics: [
      { label: '通高', value: '15.8 m' },
      { label: '层数', value: '13 级' },
      { label: '今日客流', value: '946 人' },
      { label: '倾斜监测', value: '0.03°' },
    ],
  },
  {
    id: 'pearl',
    name: '水城明珠大剧场',
    en: 'Water City Pearl Theatre',
    layer: 'tourism',
    district: 'lakeside',
    pos: [-24.5, 15.4],
    height: 0.62,
    tag: '文旅演艺',
    desc: '东昌湖西岸湖滨路上的球形穹顶剧场，可开合屋盖设计，是水城夜间演艺与灯光秀的核心舞台。',
    metrics: [
      { label: '座席', value: '1,860 座' },
      { label: '今日场次', value: '3 场' },
      { label: '上座率', value: '87%' },
      { label: '能耗', value: '412 kWh' },
    ],
  },
  {
    id: 'kongfansen',
    name: '孔繁森同志纪念馆',
    en: 'Kong Fansen Memorial',
    layer: 'tourism',
    district: 'lakeside',
    pos: [-21.5, -23.7],
    height: 0.3,
    tag: '全国爱国主义教育基地',
    desc: '东昌湖西北岸的纪念馆，1995 年落成，年接待参观者逾 40 万人次。',
    metrics: [
      { label: '建筑面积', value: '5,700 ㎡' },
      { label: '馆藏文物', value: '1,080 件' },
      { label: '今日参观', value: '1,264 人' },
      { label: '讲解场次', value: '18 场' },
    ],
  },
  {
    id: 'gov',
    name: '聊城市人民政府',
    en: 'Municipal Government',
    layer: 'buildings',
    district: 'oldtown',
    pos: [27.5, -25.9],
    height: 1.3,
    tag: '政务枢纽',
    desc: '东昌西路市级政务服务与城市运行管理中心，本平台的数据汇聚与指挥调度节点。',
    metrics: [
      { label: '接入系统', value: '86 个' },
      { label: '日均事项', value: '4,120 件' },
      { label: '办结率', value: '98.4%' },
      { label: '数据吞吐', value: '2.7 TB/日' },
    ],
  },
  {
    id: 'zhenhua',
    name: '振华五星百货',
    en: 'Zhenhua Department Store',
    layer: 'buildings',
    district: 'oldtown',
    pos: [34.6, -39.6],
    height: 1.1,
    tag: '老城商圈',
    desc: '柳园北路老牌商业地标，与东昌路商圈共同构成古城以东的传统零售中心。',
    metrics: [
      { label: '建筑面积', value: '9.6 万㎡' },
      { label: '实时客流', value: '7,320 人' },
      { label: '车位占用', value: '68%' },
      { label: '今日能耗', value: '9,400 kWh' },
    ],
  },
  {
    id: 'lcpark',
    name: '聊城公园',
    en: 'Liaocheng Park',
    layer: 'tourism',
    district: 'oldtown',
    pos: [55.4, -21],
    height: 0.25,
    tag: '城市公园',
    desc: '利民东路综合性城市公园，是老城区东部最主要的开放绿地。',
    metrics: [
      { label: '占地', value: '21.4 万㎡' },
      { label: '绿化率', value: '82%' },
      { label: '今日入园', value: '9,850 人' },
      { label: '空气质量', value: '优' },
    ],
  },
  {
    id: 'wanda',
    name: '万达广场',
    en: 'Wanda Plaza',
    layer: 'buildings',
    district: 'newnorth',
    pos: [26.6, -76.8],
    height: 1.5,
    tag: '商业综合体',
    desc: '柳园北路商业综合体，北部新区体量最大的消费目的地，屋顶光伏年发电 210 万度。',
    metrics: [
      { label: '建筑面积', value: '32 万㎡' },
      { label: '实时客流', value: '18,240 人' },
      { label: '车位占用', value: '76%' },
      { label: '今日能耗', value: '3.1 万 kWh' },
    ],
  },
  {
    id: 'yifeng',
    name: '京都亿沣广场',
    en: 'Yifeng Plaza',
    layer: 'buildings',
    district: 'newnorth',
    pos: [52.9, -62.6],
    height: 1.2,
    tag: '商业综合体',
    desc: '建设东路商业综合体，服务北部新区居住组团的社区型商业中心。',
    metrics: [
      { label: '建筑面积', value: '14 万㎡' },
      { label: '实时客流', value: '6,410 人' },
      { label: '车位占用', value: '61%' },
      { label: '今日能耗', value: '1.2 万 kWh' },
    ],
  },
  {
    id: 'vocational',
    name: '聊城职业技术学院',
    en: 'Liaocheng Vocational College',
    layer: 'buildings',
    district: 'newnorth',
    pos: [59.1, -89.7],
    height: 0.9,
    tag: '高职院校',
    desc: '花园北路南校区，北部新区职业教育核心，在校生约 1.6 万人。',
    metrics: [
      { label: '占地', value: '1,200 亩' },
      { label: '在校生', value: '16,000 人' },
      { label: '实训基地', value: '62 个' },
      { label: '园区能耗', value: '8,600 kWh' },
    ],
  },
  {
    id: 'univ',
    name: '聊城大学（西校区）',
    en: 'Liaocheng University · West',
    layer: 'buildings',
    district: 'campus',
    pos: [46.3, 21],
    height: 1.1,
    tag: '省属重点高校',
    desc: '山东省属综合性大学主校区，湖南路北侧，为区内人才与科研输出主阵地。',
    metrics: [
      { label: '占地', value: '2,000 亩' },
      { label: '在校生', value: '36,000 人' },
      { label: '实验室', value: '124 个' },
      { label: '园区能耗', value: '1.8 万 kWh' },
    ],
  },
  {
    id: 'univeast',
    name: '聊城大学东校区',
    en: 'Liaocheng University · East',
    layer: 'buildings',
    district: 'campus',
    pos: [73.9, 28.6],
    height: 1,
    tag: '高校组团',
    desc: '湖南路 1 号，与西校区隔街相望，承担理工与医学院系教学。',
    metrics: [
      { label: '占地', value: '860 亩' },
      { label: '在校生', value: '14,200 人' },
      { label: '实验室', value: '58 个' },
      { label: '园区能耗', value: '9,300 kWh' },
    ],
  },
  {
    id: 'sports',
    name: '聊城市体育公园',
    en: 'Sports Park',
    layer: 'buildings',
    district: 'campus',
    pos: [65, 44.6],
    height: 0.7,
    tag: '文体设施',
    desc: '“一场两馆”体育综合体，可容纳 3.2 万人，承办省级赛事与大型活动。',
    metrics: [
      { label: '容纳人数', value: '32,000 人' },
      { label: '今日活动', value: '2 场' },
      { label: '实时人数', value: '5,120 人' },
      { label: '安保等级', value: '二级' },
    ],
  },
  {
    id: 'dangdai',
    name: '当代国际广场',
    en: 'Modern International Plaza',
    layer: 'buildings',
    district: 'hitech',
    pos: [132.6, -38.2],
    height: 1.6,
    tag: '开发区商务地标',
    desc: '东部新城当代路商务集群，是开发区最集中的写字楼与总部楼宇片区。',
    metrics: [
      { label: '建筑面积', value: '26 万㎡' },
      { label: '入驻企业', value: '412 家' },
      { label: '楼宇入驻率', value: '88%' },
      { label: '今日能耗', value: '2.4 万 kWh' },
    ],
  },
  {
    id: 'datacenter',
    name: '城市大数据中心',
    en: 'City Data Center',
    layer: 'network',
    district: 'hitech',
    pos: [112, -18],
    height: 1,
    tag: '算力枢纽 · 平台节点',
    desc: '承载全区政务云与视频汇聚平台，机架 3,200 个，PUE 1.28。位置为开发区内的平台演示选址。',
    metrics: [
      { label: '机架数', value: '3,200 个' },
      { label: '算力', value: '420 PFLOPS' },
      { label: 'PUE', value: '1.28' },
      { label: '链路负载', value: '63%' },
    ],
  },
  {
    id: 'districtgov',
    name: '东昌府区行政中心',
    en: 'District Government',
    layer: 'buildings',
    district: 'south',
    pos: [65.4, 70.1],
    height: 1.1,
    tag: '区级政务',
    desc: '松桂路东昌府区人民政府，南部组团的行政服务核心。',
    metrics: [
      { label: '接入系统', value: '54 个' },
      { label: '日均事项', value: '2,760 件' },
      { label: '办结率', value: '97.6%' },
      { label: '数据吞吐', value: '1.1 TB/日' },
    ],
  },
  {
    id: 'hospital',
    name: '市人民医院 · 东昌府院区',
    en: 'People Hospital · Dongchangfu',
    layer: 'buildings',
    district: 'south',
    pos: [41.3, 77.4],
    height: 1.2,
    tag: '三级甲等',
    desc: '松桂路 128 号区域医疗中心，急救半径覆盖东昌府区南部全域，平均出车响应 8 分钟。',
    metrics: [
      { label: '开放床位', value: '2,600 张' },
      { label: '今日门诊', value: '6,842 人次' },
      { label: '急救在途', value: '4 车' },
      { label: '床位占用', value: '89%' },
    ],
  },
  {
    id: 'jiangdi',
    name: '姜堤乐园',
    en: 'Jiangdi Amusement Park',
    layer: 'tourism',
    district: 'south',
    pos: [10.6, 72.9],
    height: 0.35,
    tag: '国家 4A 景区',
    desc: '徒骇河畔的生态游乐园，王光宇大桥东侧，是城区南部的主要郊游目的地。',
    metrics: [
      { label: '占地', value: '1,200 亩' },
      { label: '今日客流', value: '4,180 人' },
      { label: '游乐设施', value: '32 项' },
      { label: '安全巡检', value: '正常' },
    ],
  },
  {
    id: 'nanhu',
    name: '聊城南湖公园',
    en: 'South Lake Park',
    layer: 'tourism',
    district: 'south',
    pos: [-6.5, 105.4],
    height: 0.2,
    tag: '生态公园',
    desc: '南环路水城大道路口的湖体公园，与望岳湖共同构成城区南缘的生态缓冲带。',
    metrics: [
      { label: '水面面积', value: '48 万㎡' },
      { label: '绿化率', value: '86%' },
      { label: '今日入园', value: '3,240 人' },
      { label: '水质指数', value: '91 WQI' },
    ],
  },
  {
    id: 'wangyue',
    name: '望岳湖森林公园',
    en: 'Wangyue Lake Forest Park',
    layer: 'tourism',
    district: 'south',
    pos: [-22.8, 131.8],
    height: 0.2,
    tag: '旅游度假区',
    desc: '江北水城旅游度假区内的大型水面与林地，是场景南界最主要的生态斑块。',
    metrics: [
      { label: '水面面积', value: '162 万㎡' },
      { label: '林地面积', value: '2,400 亩' },
      { label: '今日入园', value: '1,860 人' },
      { label: '负氧离子', value: '2,100 个/cm³' },
    ],
  },
  {
    id: 'station',
    name: '聊城站',
    en: 'Liaocheng Railway Station',
    layer: 'traffic',
    district: 'westhub',
    pos: [-46.4, -29.4],
    height: 0.5,
    tag: '对外枢纽',
    desc: '京九铁路与邯济铁路交汇站，位于东昌西路西端，站前广场接驳 21 条公交线路。',
    metrics: [
      { label: '日发送', value: '1.9 万人次' },
      { label: '实时候车', value: '2,340 人' },
      { label: '接驳公交', value: '21 条' },
      { label: '出租排队', value: '46 辆' },
    ],
  },
  {
    id: 'weststation',
    name: '聊城西站',
    en: 'Liaocheng West Station',
    layer: 'traffic',
    district: 'westhub',
    pos: [-154.7, 27.4],
    height: 0.66,
    tag: '高铁门户',
    desc: '济郑高铁沿线车站，距光岳楼西南 7.7 km，30 分钟直达济南西，1 小时通达郑州东。',
    metrics: [
      { label: '日发送', value: '2.8 万人次' },
      { label: '停靠车次', value: '68 对' },
      { label: '换乘时间', value: '6.5 min' },
      { label: '客运准点', value: '96.1%' },
    ],
  },
  {
    id: 'gaotie',
    name: '高铁新区',
    en: 'High-speed Rail New Town',
    layer: 'buildings',
    district: 'westhub',
    pos: [-151.5, 23.9],
    height: 0.9,
    tag: '站城组团',
    desc: '环聊城西站规划建设的站城一体组团，与主城区之间尚有约 6 km 的农田间隔。',
    metrics: [
      { label: '规划面积', value: '18.6 km²' },
      { label: '已建成', value: '31%' },
      { label: '在建项目', value: '24 个' },
      { label: '常住人口', value: '2.4 万' },
    ],
  },
]

/* ------------------------------------------------------------------ *
 * 路网 = 真实主次干道 + 古城四关大街
 *
 * ROADS_GEO 是 OSM 实测折线；四关大街在真实路网里被拆成很多条巷道，
 * 单独按古城岛轮廓补一组跨湖引堤，让"四门通四关"的形制读得出来。
 * ------------------------------------------------------------------ */
const IB = CITY.island

export const ROADS = [
  ...ROADS_GEO,
  { id: 'north-gate', name: '楼北大街 · 北关', cls: 'gate', w: 1.5, pts: [[0, IB.minZ + 0.2], [0, -29]] },
  { id: 'south-gate', name: '楼南大街 · 南关', cls: 'gate', w: 1.5, pts: [[0, IB.maxZ - 0.2], [0, 28.2]] },
  { id: 'east-gate', name: '楼东大街 · 东关', cls: 'gate', w: 1.5, pts: [[IB.maxX - 0.2, 0], [20.5, 0]] },
  { id: 'west-gate', name: '楼西大街 · 西关', cls: 'gate', w: 1.5, pts: [[IB.minX + 0.2, 0], [-22.5, 0]] },
]

/* ------------------------------------------------------------------ *
 * 建成区掩膜
 *
 * 东昌府区不是铺满 16km × 16km 的连续城市：主城区是一个偏东北的椭圆，
 * 高铁新区、侯营、许营是与主城区之间隔着农田的独立组团。
 * 建筑与人口密度都乘上这个掩膜，城市轮廓才不会糊成一整块。
 * ------------------------------------------------------------------ */
export const URBAN_BLOBS = [
  { name: '主城区', x: 50, z: -18, rx: 118, rz: 122, w: 1 },
  { name: '高铁新区', x: -152, z: 26, rx: 30, rz: 26, w: 0.85 },
  { name: '侯营镇', x: -148, z: 94, rx: 11, rz: 11, w: 0.55 },
  { name: '许营镇', x: 161, z: 105, rx: 12, rz: 12, w: 0.55 },
  { name: '望岳湖度假区', x: -20, z: 128, rx: 17, rz: 15, w: 0.5 },
]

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

/** 点是否紧邻河道（古运河 / 徒骇河） */
export function nearRiver(x, z, pad) {
  const pad2 = pad * pad
  for (const line of [CANAL, TUHAI]) {
    for (let i = 0; i < line.length - 1; i++) {
      const s = { ax: line[i][0], az: line[i][1], bx: line[i + 1][0], bz: line[i + 1][1] }
      if (segDist2(x, z, s) < pad2) return true
    }
  }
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

        if (d.id === 'ancient') {
          if (!inAncientCity(jx, jz)) continue
        } else if (inAncientCity(jx, jz)) continue

        if (inLake(jx, jz)) continue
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
      if (inLake(x, z)) continue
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
export const FLYLINES = [
  { from: [112, -18], to: [0, 0], label: '古城景区专网' },
  { from: [112, -18], to: [-46.4, -29.4], label: '铁路枢纽干线' },
  { from: [112, -18], to: [-154.7, 27.4], label: '高铁站算力链路' },
  { from: [112, -18], to: [46.3, 21], label: '教育城域网' },
  { from: [112, -18], to: [41.3, 77.4], label: '医疗急救专网' },
  { from: [112, -18], to: [27.5, -25.9], label: '政务云主链路' },
  { from: [112, -18], to: [-24.5, 15.4], label: '文旅演艺回传' },
  { from: [27.5, -25.9], to: [65.4, 70.1], label: '市区两级政务链路' },
  { from: [112, -18], to: [26.6, -76.8], label: '北部新区商圈专线' },
]

/* ------------------------------------------------------------------ *
 * 能源站点
 * ------------------------------------------------------------------ */
export const ENERGY_NODES = [
  { name: '东昌 220kV 变电站', pos: [95, -12], load: 78, cap: '220 kV' },
  { name: '湖西 110kV 变电站', pos: [-38, 6], load: 64, cap: '110 kV' },
  { name: '北城 110kV 变电站', pos: [30, -95], load: 71, cap: '110 kV' },
  { name: '南部产业热电厂', pos: [55, 96], load: 86, cap: '2×135 MW' },
  { name: '运河储能电站', pos: [14, -60], load: 42, cap: '100 MWh' },
  { name: '光岳分布式光伏', pos: [-6, 6], load: 33, cap: '12 MWp' },
  { name: '高铁新区 110kV 变电站', pos: [-148, 20], load: 38, cap: '110 kV' },
]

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
      if (inLake(x, z)) continue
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

  // 各片区的人口密度基准（人/km²）
  const BASE = {
    ancient: 12000,
    lakeside: 6500,
    campus: 15000,
    oldtown: 19000,
    newnorth: 14500,
    hitech: 12000,
    south: 5200,
    westhub: 9800,
  }

  for (let x = -CITY.extent; x < CITY.extent; x += cell) {
    for (let z = -CITY.extent; z < CITY.extent; z += cell) {
      const cx = x + cell / 2
      const cz = z + cell / 2

      const district = districtAt(cx, cz)
      if (!district) continue
      const base = BASE[district.id] ?? 5000

      // 湖面上不住人
      if (inLake(cx, cz)) continue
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
export const OD_FLOWS = [
  { from: [45, -85], to: [115, 0], label: '北部新区 → 东部新城', volume: 8.6 },
  { from: [-60, 0], to: [32, -22], label: '西部枢纽 → 运河商务', volume: 6.2 },
  { from: [35, 92], to: [32, -22], label: '南部产业 → 运河商务', volume: 4.4 },
  { from: [58, 34], to: [32, -22], label: '大学科教 → 运河商务', volume: 7.1 },
  { from: [-60, 0], to: [115, 0], label: '西部枢纽 → 东部新城', volume: 5.3 },
  { from: [-12, 8], to: [-0.6, 0], label: '湖滨文旅 → 古城核心', volume: 3.8 },
  { from: [115, 0], to: [58, 34], label: '东部新城 → 大学科教', volume: 3.2 },
  { from: [32, -22], to: [35, 92], label: '运河商务 → 南部产业', volume: 2.9 },
  { from: [45, -85], to: [32, -22], label: '北部新区 → 运河商务', volume: 6.8 },
]

/* ------------------------------------------------------------------ *
 * 环境微站
 * ------------------------------------------------------------------ */
export const ENV_STATIONS = [
  { name: '古城站', pos: [2, 3], aqi: 52, pm25: 31 },
  { name: '湖滨站', pos: [-20, 12], aqi: 45, pm25: 24 },
  { name: '高新站', pos: [118, -20], aqi: 68, pm25: 44 },
  { name: '大学城站', pos: [58, 26], aqi: 49, pm25: 27 },
  { name: '北部新区站', pos: [44, -78], aqi: 61, pm25: 39 },
  { name: '南部园区站', pos: [48, 84], aqi: 83, pm25: 58 },
  { name: '西站枢纽站', pos: [-150, 26], aqi: 57, pm25: 36 },
]
