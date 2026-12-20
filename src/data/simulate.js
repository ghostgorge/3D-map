/**
 * 业务数据模拟器
 *
 * 前端 mock 数据源与后端 SIMULATE=1 共用。它只读当前快照、返回变化量，
 * 不修改入参 —— 由调用方把变化写进自己的存储（响应式对象或数据库），
 * 再按统一的消息格式广播出去。
 *
 * 变化量格式：
 *   { metrics: { ...字段补丁 }, upserts: { energy: [...], env: [...], cameras: [...], events: [...] } }
 *   upserts 里是**完整记录**，不是字段补丁。
 *
 * 注意：metrics.alarms / overdue / disposalRate 不在这里算，由数据层在写入事件后统一重算，
 * 这样外部系统推送事件、值班员操作工单时都能得到一致的统计。
 *
 * 处置推进：模拟器会让「没人碰过」的告警沿标准路径慢慢往前走（派单 → 签收 → 提交 → 通过），
 * 一旦值班员在界面上操作过某条告警（manual = true），模拟器就不再动它。
 */

import { defaultDept, DEPT_MAP } from './org.js'
import { EVENT_TEMPLATES, makeEvent } from './seed.js'
import { applyAction, isActive } from './workflow.js'

/** 每种状态下模拟器会执行的下一步 */
const NEXT = { reported: 'dispatch', dispatched: 'accept', processing: 'submit', reviewing: 'approve' }
/** 一步至少间隔多久（毫秒），避免一拍之内连跳几级 */
const STEP_GAP_MS = 12_000

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

export function createSimulator({ rand = Math.random, now = Date.now } = {}) {
  let ticks = 0
  let tplIndex = 0
  const jitter = () => rand() - 0.5
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]

  function tick(snap) {
    ticks++
    const l = snap.metrics
    const metrics = {
      vehicles: Math.round(Math.max(8000, l.vehicles + jitter() * 420)),
      congestion: +clamp(l.congestion + jitter() * 0.09, 1, 3.2).toFixed(2),
      aqi: Math.round(clamp(l.aqi + jitter() * 4, 20, 140)),
      online: +clamp(l.online + jitter() * 0.25, 93, 99.9).toFixed(1),
      energy: +Math.max(2, l.energy + jitter() * 0.12).toFixed(2),
      visitors: +Math.max(0.5, l.visitors + jitter() * 0.08).toFixed(2),
      population: +(l.population + jitter() * 0.03).toFixed(2),
    }

    const upserts = {}
    const add = (col, item) => (upserts[col] ??= []).push(item)

    // 能源站负荷：每次抖动两个站
    if (snap.energy.length) {
      for (let k = 0; k < 2; k++) {
        const n = pick(snap.energy)
        add('energy', { ...n, load: Math.round(clamp(n.load + jitter() * 6, 20, 98)) })
      }
    }

    // 空气微站读数
    if (snap.env.length) {
      const s = pick(snap.env)
      const aqi = Math.round(clamp(s.aqi + jitter() * 6, 25, 160))
      add('env', { ...s, aqi, pm25: Math.round(aqi * 0.64) })
    }

    // 监控点位：偶尔掉线 / 恢复，并产生对应事件
    if (snap.cameras.length && rand() < 0.05) {
      const c = pick(snap.cameras)
      const online = !c.online
      add('cameras', { ...c, online })
      add(
        'events',
        makeEvent(
          online
            ? { level: 'info', source: 'security', text: `${c.road} ${c.id} 监控点位恢复在线` }
            : { level: 'bad', source: 'security', text: `${c.road} ${c.id} 监控点位离线` },
          now(),
          { ref: { collection: 'cameras', id: c.id }, pos: c.pos },
        ),
      )
    }

    // 常规事件：约每 3 拍一条
    if (ticks % 3 === 0) {
      add('events', makeEvent(EVENT_TEMPLATES[tplIndex++ % EVENT_TEMPLATES.length], now()))
    }

    // 处置推进：每拍最多推进两条（各一步）。
    // 处置速度要明显快于告警产生速度（约每 10 秒一条），否则未办结数会一直涨
    const t = now()
    const movable = snap.events.filter((x) => {
      if (!isActive(x) || x.manual) return false
      const last = x.history?.at(-1)?.at ?? x.time
      return t - Date.parse(last) >= STEP_GAP_MS
    })
    for (const e of movable.slice(0, 2)) {
      if (rand() < 0.6) {
        const action = NEXT[e.status]
        const dept = action === 'dispatch' ? defaultDept(e.source) : undefined
        const actor = action === 'accept' || action === 'submit' ? (DEPT_MAP[e.dept]?.name ?? '处置部门') : '值班员'
        try {
          add('events', applyAction(e, action, { dept, actor, note: action === 'submit' ? '已到场处置完毕' : undefined, now: t }))
        } catch {
          // 外部系统写入了不规范的状态，跳过
        }
      }
    }

    return { metrics, upserts }
  }

  return { tick }
}
