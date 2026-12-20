/**
 * 站点配置（阶段 4 配置后台）—— 前端、后端、mock 共用。本文件不依赖 Vue / 浏览器。
 *
 * 设计：「默认值 + 覆盖」
 *   src/data/city.js 里的地标、片区、图层，以及本文件的 DEFAULT_CARDS 是默认值（随代码升级）；
 *   数据库只存管理员改过的那部分（覆盖项）。前端启动时把覆盖项叠到默认值上。
 *   好处：没改过的条目随代码更新自动生效；任何一条都能「恢复默认」；库坏了或接口不通时 city.js 兜底。
 *
 * 覆盖项：{ kind, id, data, deleted, updatedAt, updatedBy }
 *   data      只含改过的字段（见 SCHEMA）
 *   deleted   隐藏一条内置项（只有地标、指标卡可以删除；图层、片区用 hidden / 不可删）
 *   id 不在默认值里 → 新增项（只有地标、指标卡可以新增）
 *
 * 不可配置的：片区范围、颜色、建筑生成参数、道路水系等几何 —— 改了会让建筑重新生成、
 * 和真实地理对不上，属于阶段 6「城市配置包」的范围。
 */

export const KINDS = ['landmark', 'district', 'layer', 'card']

export const KIND_META = {
  landmark: { label: '地标点位', canCreate: true, canDelete: true },
  district: { label: '片区信息', canCreate: false, canDelete: false },
  layer: { label: '图层', canCreate: false, canDelete: false },
  card: { label: '顶部指标卡', canCreate: true, canDelete: true },
}

/** 地标可归属的图层（决定颜色和随哪个图层开关显隐） */
export const LANDMARK_LAYERS = {
  tourism: '文旅景区',
  buildings: '建筑楼宇',
  traffic: '交通流量',
  network: '数据链路',
}

/** 场景坐标范围（±400 单位 = ±20km），防止点位被填到天边 */
export const POS_LIMIT = 400

/* ------------------------------------------------------------------ *
 * 字段定义
 *   type: str | num | int | bool | enum | pos | list
 * ------------------------------------------------------------------ */
const str = (max, opts = {}) => ({ type: 'str', max, ...opts })
const num = (min, max, opts = {}) => ({ type: 'num', min, max, ...opts })

export const SCHEMA = {
  landmark: {
    name: str(40, { label: '名称', required: true, min: 1 }),
    en: str(60, { label: '英文名' }),
    layer: { type: 'enum', values: Object.keys(LANDMARK_LAYERS), label: '所属图层', required: true },
    district: str(32, { label: '所属片区', nullable: true }),
    pos: { type: 'pos', label: '位置', required: true },
    height: num(0.05, 3, { label: '模型高度' }),
    tag: str(40, { label: '标签' }),
    desc: str(500, { label: '简介' }),
    metrics: {
      type: 'list',
      max: 8,
      label: '数据项',
      item: { label: str(16, { required: true, min: 1 }), value: str(24, { required: true }) },
    },
  },
  district: {
    name: str(40, { label: '名称', min: 1 }),
    short: str(12, { label: '简称', min: 1 }),
    intro: str(500, { label: '简介' }),
    area: str(16, { label: '面积' }),
    population: str(16, { label: '人口' }),
    metrics: {
      type: 'list',
      max: 6,
      label: '指标',
      item: {
        label: str(16, { required: true, min: 1 }),
        value: num(-1e9, 1e9, { required: true }),
        unit: str(10),
        max: num(0, 1e9, { required: true, exclusiveMin: true }),
      },
    },
  },
  layer: {
    name: str(12, { label: '名称', min: 1 }),
    desc: str(60, { label: '说明' }),
    defaultOn: { type: 'bool', label: '默认开启' },
    hidden: { type: 'bool', label: '在侧栏隐藏' },
  },
  card: {
    key: { type: 'str', max: 32, pattern: /^[A-Za-z][A-Za-z0-9_]{0,31}$/, label: '指标字段', required: true },
    label: str(16, { label: '名称', required: true, min: 1 }),
    unit: str(8, { label: '单位' }),
    digits: { type: 'int', min: 0, max: 3, label: '小数位' },
    warn: num(-1e9, 1e9, { label: '黄色阈值', nullable: true }),
    bad: num(-1e9, 1e9, { label: '红色阈值', nullable: true }),
    dir: { type: 'enum', values: ['high', 'low'], label: '超阈值方向' },
    order: { type: 'int', min: 0, max: 999, label: '排序' },
    hidden: { type: 'bool', label: '隐藏' },
  },
}

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/

/* ------------------------------------------------------------------ *
 * 顶部指标卡默认值（原来写死在 TopBar.vue 里）
 *   key   取 data.metrics 的哪个字段。外部系统 PATCH /metrics 推一个新字段，再在后台加一张卡，就能上屏
 *   warn / bad 阈值；dir = high 表示数值越大越坏，low 表示越小越坏
 * ------------------------------------------------------------------ */
export const DEFAULT_CARDS = [
  { id: 'population', key: 'population', label: '常住人口', unit: '万人', digits: 1, warn: null, bad: null, dir: 'high', order: 10 },
  { id: 'vehicles', key: 'vehicles', label: '在途车辆', unit: '辆', digits: 0, warn: null, bad: null, dir: 'high', order: 20 },
  { id: 'congestion', key: 'congestion', label: '路网拥堵指数', unit: '', digits: 2, warn: 1.8, bad: 2.2, dir: 'high', order: 30 },
  { id: 'aqi', key: 'aqi', label: '空气质量', unit: 'AQI', digits: 0, warn: 75, bad: 100, dir: 'high', order: 40 },
  // 告警卡有专门的行为：显示超时数、点击打开处置中心、有超时就标红
  { id: 'alarms', key: 'alarms', label: '实时告警', unit: '起', digits: 0, warn: 5, bad: 10, dir: 'high', order: 50 },
  { id: 'online', key: 'online', label: '设备在线率', unit: '%', digits: 1, warn: 95, bad: null, dir: 'low', order: 60 },
]

/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

function checkField(def, v, path) {
  if (v === null && def.nullable) return null
  switch (def.type) {
    case 'str':
      if (typeof v !== 'string') return `${path} 应为文本`
      if (def.min && v.trim().length < def.min) return `${path} 不能为空`
      if (v.length > def.max) return `${path} 不能超过 ${def.max} 个字`
      if (def.pattern && !def.pattern.test(v)) return `${path} 格式不正确`
      return null
    case 'num':
    case 'int':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `${path} 应为数字`
      if (def.type === 'int' && !Number.isInteger(v)) return `${path} 应为整数`
      if (v < def.min || v > def.max || (def.exclusiveMin && v === def.min)) return `${path} 超出范围`
      return null
    case 'bool':
      return typeof v === 'boolean' ? null : `${path} 应为是 / 否`
    case 'enum':
      return def.values.includes(v) ? null : `${path} 取值不正确`
    case 'pos':
      if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        return `${path} 应为 [x, z] 坐标`
      }
      if (v.some((n) => Math.abs(n) > POS_LIMIT)) return `${path} 超出场景范围`
      return null
    case 'list': {
      if (!Array.isArray(v)) return `${path} 应为列表`
      if (v.length > def.max) return `${path} 最多 ${def.max} 项`
      for (let i = 0; i < v.length; i++) {
        const it = v[i]
        if (!it || typeof it !== 'object' || Array.isArray(it)) return `${path} 第 ${i + 1} 项格式不正确`
        for (const k of Object.keys(it)) if (!def.item[k]) return `${path} 第 ${i + 1} 项有未知字段 ${k}`
        for (const [k, d] of Object.entries(def.item)) {
          if (it[k] === undefined) {
            if (d.required) return `${path} 第 ${i + 1} 项缺少 ${k}`
            continue
          }
          const e = checkField(d, it[k], `${path} 第 ${i + 1} 项 ${k}`)
          if (e) return e
        }
      }
      return null
    }
    default:
      return `${path} 类型未知`
  }
}

/**
 * 校验一条覆盖项的 data。
 *   isNew = true：新增项（不在默认值里），required 字段必须齐全
 * 返回 null 表示通过，否则返回可直接展示的原因。
 */
export function validateItem(kind, data, { isNew = false } = {}) {
  const schema = SCHEMA[kind]
  if (!schema) return `未知配置类型：${kind}`
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '配置内容格式不正确'
  for (const k of Object.keys(data)) if (!schema[k]) return `${KIND_META[kind].label}不支持字段 ${k}`
  for (const [k, def] of Object.entries(schema)) {
    const v = data[k]
    if (v === undefined) {
      if (isNew && def.required) return `缺少「${def.label ?? k}」`
      continue
    }
    const e = checkField(def, v, `「${def.label ?? k}」`)
    if (e) return e
  }
  return null
}

/* ------------------------------------------------------------------ *
 * 合并
 * ------------------------------------------------------------------ */

/** 把覆盖项列表整理成 { kind: Map<id, item> } */
export function indexOverrides(items = []) {
  const idx = Object.fromEntries(KINDS.map((k) => [k, new Map()]))
  for (const it of items) idx[it.kind]?.set(it.id, it)
  return idx
}

/**
 * 默认值 + 覆盖项 → 生效列表（不修改入参）。
 * 每条结果带 _source：default（未改）| override（改过）| custom（新增）；被删除的内置项不出现在结果里。
 * 图层中 always 的不能隐藏、不能默认关闭（地形水系是场景底座）。
 */
export function mergeKind(kind, defaults, items) {
  const over = items instanceof Map ? items : indexOverrides(items)[kind]
  const out = []
  const seen = new Set()
  for (const d of defaults) {
    seen.add(d.id)
    const o = over.get(d.id)
    if (o?.deleted) {
      if (KIND_META[kind].canDelete) continue
    }
    if (!o || o.deleted) {
      out.push({ ...d, _source: 'default' })
      continue
    }
    const data = { ...o.data }
    if (kind === 'layer' && d.always) {
      delete data.hidden
      delete data.defaultOn
    }
    if (kind === 'card') delete data.key // 内置卡的字段不能改，否则告警卡的专门行为会错位
    out.push({ ...d, ...data, _source: 'override' })
  }
  if (KIND_META[kind].canCreate) {
    for (const [id, o] of over) {
      if (seen.has(id) || o.deleted) continue
      // 新增项必须字段齐全；不合格的（比如旧版本写入的脏数据）直接跳过，不让大屏崩
      if (validateItem(kind, o.data, { isNew: true })) continue
      out.push({ id, ...o.data, _source: 'custom' })
    }
  }
  if (kind === 'card') out.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return out
}

/** 指标卡取值格式化 */
export function formatCard(card, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const d = card.digits ?? 0
  return value.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

/** 指标卡状态：'' | 'warn' | 'bad' */
export function cardTone(card, value) {
  if (typeof value !== 'number') return ''
  const worse = (t) => t !== null && t !== undefined && (card.dir === 'low' ? value < t : value > t)
  if (worse(card.bad)) return 'bad'
  if (worse(card.warn)) return 'warn'
  return ''
}
