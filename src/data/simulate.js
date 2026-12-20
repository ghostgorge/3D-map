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
 * 注意：metrics.alarms 不在这里算。它等于未关闭告警数，由数据层在写入事件后统一重算，
 * 这样外部系统推送事件时也能得到一致的告警数。
 */

import { EVENT_TEMPLATES, makeEvent } from './seed.js'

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
            : { level: 'bad', source: 'security', text: `${c.road} ${c.id} 监控点位离线，已派单核查` },
          now(),
          { ref: { collection: 'cameras', id: c.id }, pos: c.pos },
        ),
      )
    }

    // 常规事件：约每 3 拍一条
    if (ticks % 3 === 0) {
      add('events', makeEvent(EVENT_TEMPLATES[tplIndex++ % EVENT_TEMPLATES.length], now()))
    }

    // 处置：一定概率关闭最早的一条未关闭告警
    if (rand() < 0.22) {
      const open = snap.events.find((e) => e.level !== 'info' && e.status === 'open')
      if (open) add('events', { ...open, status: 'closed', closedAt: new Date(now()).toISOString() })
    }

    return { metrics, upserts }
  }

  return { tick }
}
