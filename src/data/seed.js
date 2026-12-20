/**
 * 业务数据的种子（初始快照）
 *
 * 前端 mock 数据源和后端（server/）的内存仓库、PostgreSQL 初始化都从这里取数，
 * 所以「演示数据」只有这一份，前后端不会各说各话。
 *
 * 划分原则：
 *   · 城市包（cities/<id>/，经 city.js 读取）里的是**地理骨架**（水系、路网、片区、建筑白模），
 *     不随时间变化，仍由前端直接导入；
 *   · 这里的是**业务数据**（指标、站点读数、设备状态、事件），
 *     会变化，必须经过 DataSource 获取。
 *
 * 本文件不依赖浏览器或 Vite，Node 下可直接 import。
 */

import { CITY_PKG, ENERGY_NODES, ENV_STATIONS, OD_FLOWS, generateCameras, mulberry32 } from './city.js'
import { DEPARTMENTS, defaultDept } from './org.js'
import { alarmStats, applyAction, deadlineFor } from './workflow.js'

/** 数据源对外暴露的集合名。新增集合时三处要一起改：这里、server 的 schema、docs/API.md */
export const COLLECTIONS = ['energy', 'env', 'cameras', 'od', 'events']

const pad = (n, w = 2) => String(n).padStart(w, '0')

/** 顶部与右侧栏的全域指标（演示初值；城市包 demo.metrics 可以覆盖其中任意项） */
export function seedMetrics() {
  return {
    population: 128.4, // 常住人口，万人
    vehicles: 21860, // 在途车辆，辆
    congestion: 1.42, // 路网拥堵指数
    aqi: 56, // 全域 AQI
    alarms: 0, // 实时告警数 = 未办结的 warn/bad 事件数，由数据层计算
    overdue: 0, // 超时未办结数，由数据层计算
    online: 98.6, // 设备在线率，%
    energy: 4.72, // 今日综合能耗，万 kWh
    visitors: 3.81, // 景区实时客流，万人次
    disposalRate: 94.6, // 事件处置率 = 近 24 小时告警的办结比例，由数据层计算
    ...CITY_PKG.demo.metrics,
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

/**
 * 事件模板：level 为 info / warn / bad。warn、bad 走处置流程（见 workflow.js），直到办结前都计入「实时告警」。
 * pos 是演示用的大致位置（场景坐标），用于在三维场景里标点。
 */
// 事件模板（文字与位置）来自城市包 demo.events，见 docs/CITY-PACKAGE.md
export const EVENT_TEMPLATES = CITY_PKG.demo.events

let eventSeq = 0
/**
 * 生成一条事件。id 带时间戳和自增序号，前后端各自生成也不会冲突。
 * 告警（warn / bad）从「上报」开始，并带上处置时限。
 */
export function makeEvent(tpl, now = Date.now(), extra = {}) {
  eventSeq = (eventSeq + 1) % 100000
  const { pos, ...rest } = tpl
  const isAlarm = tpl.level !== 'info'
  const ev = {
    id: `ev-${now.toString(36)}-${pad(eventSeq, 5)}`,
    time: new Date(now).toISOString(),
    ...rest,
    ...(pos && { pos }),
    status: isAlarm ? 'reported' : 'closed',
    ...extra,
  }
  if (isAlarm) {
    ev.deadline = deadlineFor(ev)
    ev.history = [{ at: ev.time, action: 'report', to: 'reported', actor: ev.source ?? '系统' }]
  }
  return ev
}

/**
 * 初始事件：最近 4 小时里的 30 条，告警分布在流程的各个阶段，
 * 让首屏就能看到「待派单 / 处置中 / 待核查 / 已办结」都有数据，
 * 其中有一条紧急告警已经超时。
 */
export function seedEvents(now = Date.now()) {
  const rand = mulberry32(7)
  const out = []
  const N = 30
  // 第 k 条告警推进到的阶段（按出现顺序）。早的大多已办结，晚的分布在各个环节；
  // 第 2 条是紧急告警，留在「待派单」并在下面改成超时
  const plan = ['closed', 'reported', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed', 'processing', 'reported', 'reviewing', 'dispatched']
  let k = 0
  for (let i = 0; i < N; i++) {
    const tpl = EVENT_TEMPLATES[i % EVENT_TEMPLATES.length]
    const t = now - (N - i) * 480_000 // 每 8 分钟一条
    let ev = makeEvent(tpl, t)
    if (ev.level !== 'info') ev = advanceTo(ev, plan[k++] ?? 'closed', t, rand)
    out.push(ev)
  }
  // 最早的一条紧急告警（2 小时时限）放在 2.5 小时前，演示超时
  const late = out.find((e) => e.level === 'bad' && e.status !== 'closed')
  if (late) {
    const t = now - 2.5 * 3600_000
    late.time = new Date(t).toISOString()
    late.deadline = deadlineFor(late)
    late.history[0].at = late.time
    // 留给值班员手动处理，模拟器不推进它，演示时始终能看到一条超时告警
    late.manual = true
  }
  out.sort((a, b) => a.time.localeCompare(b.time))
  return out
}

const PATH = ['dispatch', 'accept', 'submit', 'approve']
const PATH_TO = { dispatched: 1, processing: 2, reviewing: 3, closed: 4 }
const NOTES = { submit: '已到场处置完毕，现场照片已上传', approve: '复核无误' }

/** 沿标准路径把一条告警推进到目标状态，每步间隔几分钟 */
export function advanceTo(ev, target, t0, rand = Math.random) {
  let e = ev
  let t = t0
  for (let i = 0; i < (PATH_TO[target] ?? 0); i++) {
    t += (2 + rand() * 6) * 60_000
    const action = PATH[i]
    e = applyAction(e, action, {
      dept: action === 'dispatch' ? defaultDept(e.source) : undefined,
      note: NOTES[action],
      actor: action === 'accept' || action === 'submit' ? deptName(e.dept) : '值班员',
      now: Math.min(t, Date.now()),
    })
  }
  return e
}

const deptName = (id) => DEPARTMENTS.find((d) => d.id === id)?.name ?? '处置部门'

/** @deprecated 用 workflow.js 的 alarmStats */
export function countOpenAlarms(events) {
  return alarmStats(events).alarms
}

/** 完整初始快照 */
export function seedSnapshot(now = Date.now()) {
  const events = seedEvents(now)
  const metrics = { ...seedMetrics(), ...alarmStats(events, now) }
  return {
    metrics,
    energy: seedEnergy(),
    env: seedEnv(),
    cameras: seedCameras(),
    od: seedOd(),
    events,
  }
}
