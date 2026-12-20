/**
 * 集合定义：校验规则（JSON Schema，Fastify 用它校验写入）+ 坐标归一化。
 *
 * 坐标约定
 *   pos    = 场景坐标 [x, z]，单位 50 米，原点光岳楼（前端直接使用）
 *   lnglat = 高德 GCJ-02 经纬度 [lng, lat]（对接方通常给这个）
 * 写入时二选一即可，服务端补齐另一个；读出时两者都有。
 * 注意：lnglat 是 GCJ-02，不是 WGS-84。
 */
import { COLLECTIONS } from '../../src/data/seed.js'
import { lngLatToScene, sceneToLngLat } from '../../src/gis/projection.js'
import { STATUSES, deadlineFor, isAlarm, normalizeStatus } from '../../src/data/workflow.js'

export { COLLECTIONS }

const point = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }
const id = { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_.:-]+$' }

/** 每个集合的字段。additionalProperties 放开：对接方的扩展字段原样保存、原样返回 */
const FIELDS = {
  energy: {
    required: ['id', 'name', 'load'],
    properties: { id, name: { type: 'string' }, pos: point, lnglat: point, load: { type: 'number', minimum: 0, maximum: 150 }, cap: { type: 'string' } },
  },
  env: {
    required: ['id', 'name', 'aqi'],
    properties: { id, name: { type: 'string' }, pos: point, lnglat: point, aqi: { type: 'number', minimum: 0 }, pm25: { type: 'number', minimum: 0 } },
  },
  cameras: {
    required: ['id', 'online'],
    properties: { id, name: { type: 'string' }, pos: point, lnglat: point, online: { type: 'boolean' }, yaw: { type: 'number' }, type: { type: 'string' }, road: { type: 'string' } },
  },
  od: {
    required: ['id', 'label', 'volume'],
    properties: { id, label: { type: 'string' }, from: point, to: point, fromLnglat: point, toLnglat: point, volume: { type: 'number', minimum: 0 } },
  },
  events: {
    required: ['id', 'level', 'text'],
    properties: {
      id,
      time: { type: 'string', format: 'date-time' },
      level: { enum: ['info', 'warn', 'bad'] },
      source: { type: 'string' },
      text: { type: 'string', maxLength: 500 },
      // open 为阶段 1 的旧值，等同 reported
      status: { enum: [...STATUSES, 'open'] },
      dept: { type: 'string' },
      deadline: { type: 'string', format: 'date-time' },
      history: { type: 'array', items: { type: 'object' } },
      pos: point,
      lnglat: point,
    },
  },
}

/** 有坐标的集合必须给 pos 或 lnglat 之一 */
const NEEDS_POINT = { energy: ['pos', 'lnglat'], env: ['pos', 'lnglat'], cameras: ['pos', 'lnglat'] }

export function itemSchema(col) {
  const f = FIELDS[col]
  const s = { type: 'object', required: f.required, properties: f.properties, additionalProperties: true }
  if (NEEDS_POINT[col]) s.anyOf = NEEDS_POINT[col].map((k) => ({ required: [k] }))
  if (col === 'od') s.allOf = [{ anyOf: [{ required: ['from'] }, { required: ['fromLnglat'] }] }, { anyOf: [{ required: ['to'] }, { required: ['toLnglat'] }] }]
  return s
}

const round = (v, d) => +v.toFixed(d)
const toScene = ([lng, lat]) => lngLatToScene(lng, lat).map((v) => round(v, 3))
const toLngLat = ([x, z]) => sceneToLngLat(x, z).map((v) => round(v, 6))

/** 补齐坐标、默认值。返回新对象，不改入参 */
export function normalize(col, item, now = new Date()) {
  const out = { ...item }
  if (col === 'od') {
    out.from ??= toScene(out.fromLnglat)
    out.to ??= toScene(out.toLnglat)
    out.fromLnglat ??= toLngLat(out.from)
    out.toLnglat ??= toLngLat(out.to)
    return out
  }
  if (out.lnglat && !out.pos) out.pos = toScene(out.lnglat)
  if (out.pos && !out.lnglat) out.lnglat = toLngLat(out.pos)
  if (col === 'events') {
    out.time ??= now.toISOString()
    out.source ??= 'external'
    out.status = normalizeStatus(out)
    if (isAlarm(out)) {
      out.deadline ??= deadlineFor(out)
      out.history ??= [{ at: out.time, action: 'report', to: 'reported', actor: out.source }]
    }
  }
  if (col === 'cameras') out.name ??= `监控点位 ${out.id}`
  return out
}

/** 几何（PostGIS 用）：返回 [类型, 坐标] 或 null */
export function geometryOf(col, rec) {
  if (col === 'od') return ['LineString', [rec.fromLnglat, rec.toLnglat]]
  return rec.lnglat ? ['Point', rec.lnglat] : null
}
