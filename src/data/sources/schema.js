/**
 * 实时数据的统一格式与校验。
 *
 * 无论数据来自模拟器、HTTP 还是 WebSocket，进入 store 之前都要过这里：
 * 只接受已知字段、有限数值、合理范围，其余丢弃。
 * 后端一条脏数据（null、字符串、NaN、超长文本）不应该把 HUD 搞成 "NaN万人"。
 */

/** 顶栏 / 右栏用到的全部指标，及各自的合法范围 */
export const METRIC_FIELDS = {
  population: { min: 0, max: 1000, unit: '万人' }, // 常住人口
  vehicles: { min: 0, max: 1e7, unit: '辆', int: true }, // 在途车辆
  congestion: { min: 1, max: 10, unit: '' }, // 路网拥堵指数
  aqi: { min: 0, max: 999, unit: 'AQI', int: true }, // 空气质量指数
  alarms: { min: 0, max: 1e5, unit: '起', int: true }, // 实时告警
  online: { min: 0, max: 100, unit: '%' }, // 设备在线率
  energy: { min: 0, max: 1e4, unit: '万 kWh' }, // 今日综合能耗
  visitors: { min: 0, max: 1e4, unit: '万人次' }, // 景区实时客流
}

export const EVENT_LEVELS = ['', 'warn', 'bad'] // 正常 / 预警 / 告警
const MAX_TEXT = 120

/**
 * 校验一批指标（可以是部分字段）。
 * @returns {object} 只含合法字段的新对象；全不合法时为空对象
 */
export function sanitizeMetrics(input) {
  const out = {}
  if (!input || typeof input !== 'object') return out
  for (const [k, spec] of Object.entries(METRIC_FIELDS)) {
    if (!(k in input)) continue
    const v = typeof input[k] === 'string' ? Number(input[k]) : input[k]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    const clamped = Math.min(spec.max, Math.max(spec.min, v))
    out[k] = spec.int ? Math.round(clamped) : clamped
  }
  return out
}

let seq = 0

/**
 * 校验一条事件。
 * @returns {{id, time, lv, text} | null}
 */
export function sanitizeEvent(input) {
  if (!input || typeof input !== 'object') return null
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) return null
  const lv = EVENT_LEVELS.includes(input.lv) ? input.lv : ''
  const t = input.time != null ? new Date(input.time) : new Date()
  const time = Number.isNaN(t.getTime()) ? new Date() : t
  return {
    id: input.id != null ? String(input.id) : `evt-${++seq}`,
    time: time.toLocaleTimeString('zh-CN', { hour12: false }),
    lv,
    text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + '…' : text,
  }
}
