/** 移动端的时间格式（与大屏 IncidentPanel 口径一致） */

export const fmtTime = (iso) =>
  iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'

export function ago(iso, now) {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h} 小时前` : `${Math.floor(h / 24)} 天前`
}

/** 剩余时限 / 超时时长 */
export function remain(e, now) {
  if (!e.deadline || e.status === 'closed') return null
  const ms = Date.parse(e.deadline) - now
  const abs = Math.abs(ms)
  const h = Math.floor(abs / 3600_000)
  const m = Math.round((abs % 3600_000) / 60_000)
  const txt = h ? `${h} 小时 ${m} 分` : `${m} 分钟`
  return ms < 0 ? { txt: `超时 ${txt}`, bad: true } : { txt: `剩余 ${txt}`, bad: ms < 30 * 60_000 }
}
