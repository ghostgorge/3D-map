/**
 * 业务数据的种子（初始快照）
 *
 * 前端 mock 数据源和后端（server/）的内存仓库、PostgreSQL 初始化都从这里取数，
 * 所以「演示数据」只有这一份，前后端不会各说各话。
 *
 * 划分原则：
 *   · city.js / geometry.js 里的是**地理骨架**（水系、路网、片区、建筑白模），
 *     不随时间变化，仍由前端直接导入；
 *   · 这里的是**业务数据**（指标、站点读数、设备状态、事件），
 *     会变化，必须经过 DataSource 获取。
 *
 * 本文件不依赖浏览器或 Vite，Node 下可直接 import。
 */

import { ENERGY_NODES, ENV_STATIONS, OD_FLOWS, generateCameras, mulberry32 } from './city.js'

/** 数据源对外暴露的集合名。新增集合时三处要一起改：这里、server 的 schema、docs/API.md */
export const COLLECTIONS = ['energy', 'env', 'cameras', 'od', 'events']

const pad = (n, w = 2) => String(n).padStart(w, '0')

/** 顶部与右侧栏的全域指标 */
export function seedMetrics() {
  return {
    population: 128.4, // 常住人口，万人
    vehicles: 21860, // 在途车辆，辆
    congestion: 1.42, // 路网拥堵指数
    aqi: 56, // 全域 AQI
    alarms: 0, // 实时告警数，= 未关闭的 warn/bad 事件数，由数据层计算
    online: 98.6, // 设备在线率，%
    energy: 4.72, // 今日综合能耗，万 kWh
    visitors: 3.81, // 景区实时客流，万人次
    disposalRate: 94.6, // 事件处置率，%
  }
}

export function seedEnergy() {
  return ENERGY_NODES.map((n, i) => ({ id: `energy-${pad(i + 1)}`, ...n }))
}

export function seedEnv() {
  return ENV_STATIONS.map((s, i) => ({ id: `env-${pad(i + 1)}`, ...s }))
}

export function seedCameras() {
  return generateCameras().map((c, i) => {
    const code = `LC-${pad(i, 4)}`
    return {
      id: code,
      name: `监控点位 ${code}`,
      pos: [+c.x.toFixed(3), +c.z.toFixed(3)],
      yaw: +c.yaw.toFixed(4),
      online: c.online,
      type: c.type,
      road: c.road,
    }
  })
}

export function seedOd() {
  return OD_FLOWS.map((f, i) => ({ id: `od-${pad(i + 1)}`, ...f }))
}

/** 事件模板：level 为 info / warn / bad。warn、bad 会计入「实时告警」直到被关闭 */
export const EVENT_TEMPLATES = [
  { level: 'info', source: 'traffic', text: '东昌路与柳园路交叉口信号配时已自动优化' },
  { level: 'warn', source: 'tourism', text: '古城楼东大街人流密度达到黄色预警阈值' },
  { level: 'info', source: 'tourism', text: '光岳楼结构健康监测数据回传正常' },
  { level: 'bad', source: 'security', text: '兴华路 K3+200 监控点位离线，已派单核查' },
  { level: 'info', source: 'environment', text: '东昌湖水质在线监测：溶解氧 7.8mg/L，达标' },
  { level: 'warn', source: 'environment', text: '南部产业区 PM2.5 小时均值升至 62μg/m³' },
  { level: 'info', source: 'traffic', text: '万达广场地下车库空余车位 428 个' },
  { level: 'info', source: 'traffic', text: '聊城西站进站客流平稳，安检通道全开' },
  { level: 'warn', source: 'energy', text: '东昌 220kV 变电站负荷率 82%，进入重载' },
  { level: 'info', source: 'network', text: '运河商务区 5G 基站扩容完成，接入 12 个小区' },
  { level: 'info', source: 'medical', text: '市人民医院急救车 3 台在途，平均响应 7.4 分钟' },
  { level: 'bad', source: 'traffic', text: '二环东路发生轻微追尾，交警 6 分钟到场' },
  { level: 'info', source: 'security', text: '山陕会馆消防物联感知设备自检通过' },
  { level: 'info', source: 'energy', text: '聊城大学片区供热管网压力正常' },
]

let eventSeq = 0
/** 生成一条事件。id 带时间戳和自增序号，前后端各自生成也不会冲突 */
export function makeEvent(tpl, now = Date.now(), extra = {}) {
  eventSeq = (eventSeq + 1) % 100000
  const isAlarm = tpl.level !== 'info'
  return {
    id: `ev-${now.toString(36)}-${pad(eventSeq, 5)}`,
    time: new Date(now).toISOString(),
    level: tpl.level,
    source: tpl.source,
    text: tpl.text,
    status: isAlarm ? 'open' : 'closed',
    ...extra,
  }
}

/** 初始事件：最近半小时里的若干条，其中有 7 条未关闭的告警 */
export function seedEvents(now = Date.now()) {
  const rand = mulberry32(7)
  const out = []
  let open = 0
  for (let i = 0; i < 18; i++) {
    const tpl = EVENT_TEMPLATES[i % EVENT_TEMPLATES.length]
    const ev = makeEvent(tpl, now - (18 - i) * 100_000)
    if (ev.status === 'open') {
      if (open >= 7 || rand() < 0.2) ev.status = 'closed'
      else open++
    }
    out.push(ev)
  }
  return out
}

/** 未关闭的告警数 */
export function countOpenAlarms(events) {
  let n = 0
  for (const e of events) if (e.level !== 'info' && e.status === 'open') n++
  return n
}

/** 完整初始快照 */
export function seedSnapshot(now = Date.now()) {
  const events = seedEvents(now)
  const metrics = seedMetrics()
  metrics.alarms = countOpenAlarms(events)
  return {
    metrics,
    energy: seedEnergy(),
    env: seedEnv(),
    cameras: seedCameras(),
    od: seedOd(),
    events,
  }
}
