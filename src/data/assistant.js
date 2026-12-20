/**
 * AI 城市助手（阶段 5）：工具定义、工具执行、系统提示、离线指令解析。前后端共用（Node 下可直接 import）。
 *
 * 四个工具分两类：
 *   操作大屏  fly_to / set_layers   服务端只校验目标、生成「动作」，由前端执行（镜头、图层开关都在浏览器里）
 *   查数据    query_alarms / generate_brief   在服务端对着仓库里的实时数据执行，结果交给模型组织语言
 *
 * 执行函数都是纯函数，输入一份上下文 ctx：
 *   { landmarks, districts, layers, cards, events, metrics, now }
 * 服务端从仓库 + 配置合并得到；前端 mock 模式（没有后端）从 useDataStore / useSiteConfig 得到。
 * 这样「目标找不到」「图层被停用」这类判断只有一份实现。
 */
import { CITY_PKG, LANDMARKS, districtAt } from './city.js'

// 「聊城市人民政府」→ 也认「人民政府」；按城市包的 city 字段去掉市名前缀
const CITY_PREFIX = new RegExp(`^${CITY_PKG.city.replace(/市$/, '')}(市)?`)
const DISTRICTS_HINT = CITY_PKG.districts.at(-1)?.name ?? '某个片区'
const SCOPE_ALL = `${CITY_PKG.name}全域`
/** 推荐问法：第一条用 hero 地标（城市包里标了 hero 的那个） */
export function assistantSuggestions() {
  const hero = LANDMARKS.find((l) => l.hero) ?? LANDMARKS[0]
  return [hero ? `带我去${hero.name.split(/\s*·\s*/)[0]}` : '回到全域', '只看交通流量和事件处置', '现在有哪些超时告警？', '生成一份全域运行简报']
}
import { STATUS_META, alarmStats, isActive, isAlarm, isOverdue } from './workflow.js'
import { DEPT_MAP, SOURCE_NAMES } from './org.js'
import { formatCard } from './siteConfig.js'

export const ALARM_SOURCES = Object.keys(SOURCE_NAMES)
const MAX_ALARMS = 30

/* ------------------------------------------------------------------ *
 * 工具定义（Claude API tool use，strict 模式：参数一定符合 schema）
 * ------------------------------------------------------------------ */
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })

export const ASSISTANT_TOOLS = [
  {
    name: 'fly_to',
    description:
      '把大屏镜头飞到一个地标、片区或告警点位，或回到全域总览，并打开它的详情。' +
      'target_id 必须取自系统提示里的地标 / 片区目录，或 query_alarms 返回的告警 id；回全域时 target_type 填 city、target_id 填空字符串。' +
      '用户说「去」「看看」「定位到」某处时直接调用，不需要先征求同意。',
    input_schema: obj({
      target_type: { type: 'string', enum: ['landmark', 'district', 'alarm', 'city'] },
      target_id: { type: 'string', description: '目标 id；city 时为空字符串' },
    }),
    strict: true,
  },
  {
    name: 'set_layers',
    description:
      '打开或关闭大屏上的图层。show / hide 填图层 id（见系统提示里的图层目录），不需要的一侧传空数组。' +
      'exclusive 为 true 表示「只看」：除 show 里的图层和底座图层外，其余全部关闭。底座图层（地形水系）不能关闭，被管理员停用的图层不能打开。',
    input_schema: obj({
      show: { type: 'array', items: { type: 'string' } },
      hide: { type: 'array', items: { type: 'string' } },
      exclusive: { type: 'boolean' },
    }),
    strict: true,
  },
  {
    name: 'query_alarms',
    description:
      '查询告警（一般 warn、紧急 bad 两级事件）的实时统计和列表，按上报时间倒序。' +
      'scope：active = 未办结，overdue = 超时未办结，all = 含已办结；district 填片区 id，全域填空字符串；limit 为返回条数（1–30）。' +
      '回答任何关于告警数量、超时、某片区事件的问题前都要先调用它，不要凭印象回答。',
    input_schema: obj({
      scope: { type: 'string', enum: ['active', 'overdue', 'all'] },
      level: { type: 'string', enum: ['any', 'warn', 'bad'] },
      district: { type: 'string', description: '片区 id，全域为空字符串' },
      source: { type: 'string', enum: ['any', ...ALARM_SOURCES] },
      limit: { type: 'integer' },
    }),
    strict: true,
  },
  {
    name: 'generate_brief',
    description:
      '取一份城市运行简报所需的实时数据：核心指标、告警统计、需要关注的告警、片区概况。' +
      '拿到数据后由你撰写简报正文。scope 为 city（全域）或片区 id；focus 为侧重点。',
    input_schema: obj({
      scope: { type: 'string', description: "'city' 或片区 id" },
      focus: { type: 'string', enum: ['overall', 'alarms', 'traffic', 'environment', 'tourism'] },
    }),
    strict: true,
  },
]

export const TOOL_NAMES = ASSISTANT_TOOLS.map((t) => t.name)

/** 前端执行的工具：结果里带 action */
export const CLIENT_TOOLS = ['fly_to', 'set_layers']

/* ------------------------------------------------------------------ *
 * 工具执行
 * ------------------------------------------------------------------ */
export class ToolInputError extends Error {}

const visibleLayers = (ctx) => ctx.layers.filter((l) => !l.hidden)
const lc = (s) => String(s ?? '').trim().toLowerCase()

/** 按 id 或名称找；名称允许包含关系（「铁塔」→ 聊城铁塔） */
function findBy(list, key) {
  const k = lc(key)
  if (!k) return null
  return (
    list.find((x) => lc(x.id) === k) ??
    list.find((x) => lc(x.name) === k || lc(x.short) === k) ??
    list.find((x) => lc(x.name).includes(k) || (k.length >= 2 && k.includes(lc(x.name))))
  )
}

const districtName = (ctx, id) => ctx.districts.find((d) => d.id === id)?.name ?? id
const eventDistrict = (e) => (Array.isArray(e.pos) ? (districtAt(e.pos[0], e.pos[1])?.id ?? null) : null)

function str(v, name) {
  if (typeof v !== 'string') throw new ToolInputError(`参数 ${name} 应为字符串`)
  return v
}
function strArr(v, name) {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new ToolInputError(`参数 ${name} 应为字符串数组`)
  return v
}
function oneOf(v, name, allowed) {
  if (!allowed.includes(v)) throw new ToolInputError(`参数 ${name} 只能是 ${allowed.join(' / ')}`)
  return v
}

function flyTo(input, ctx) {
  const type = oneOf(input.target_type, 'target_type', ['landmark', 'district', 'alarm', 'city'])
  const id = str(input.target_id ?? '', 'target_id')
  if (type === 'city') return { result: { ok: true, target: SCOPE_ALL }, action: { type: 'fly_to', target_type: 'city', id: '', name: SCOPE_ALL } }

  if (type === 'alarm') {
    const e = ctx.events.find((x) => x.id === id)
    if (!e) return { error: `没有 id 为 ${id} 的告警，请先用 query_alarms 查询` }
    if (!Array.isArray(e.pos)) return { error: `告警 ${id} 没有位置信息，无法定位` }
    return { result: { ok: true, target: e.text }, action: { type: 'fly_to', target_type: 'alarm', id: e.id, name: e.text } }
  }

  const list = type === 'landmark' ? ctx.landmarks : ctx.districts
  const hit = findBy(list, id)
  if (!hit) {
    return { error: `没有找到${type === 'landmark' ? '地标' : '片区'}「${id}」`, candidates: list.slice(0, 8).map((x) => `${x.id}（${x.name}）`) }
  }
  const extra = type === 'landmark' ? { district: districtName(ctx, hit.district) } : {}
  return { result: { ok: true, target: hit.name, ...extra }, action: { type: 'fly_to', target_type: type, id: hit.id, name: hit.name } }
}

function setLayers(input, ctx) {
  const show = strArr(input.show ?? [], 'show')
  const hide = strArr(input.hide ?? [], 'hide')
  const exclusive = !!input.exclusive
  const ignored = []
  const resolve = (keys, on) => {
    const out = []
    for (const k of keys) {
      const l = findBy(ctx.layers, k)
      if (!l) ignored.push({ layer: k, reason: '没有这个图层' })
      else if (l.hidden) ignored.push({ layer: l.name, reason: '已被管理员停用' })
      else if (!on && l.always) ignored.push({ layer: l.name, reason: '底座图层不能关闭' })
      else if (!out.includes(l.id)) out.push(l.id)
    }
    return out
  }
  const on = resolve(show, true)
  let off = resolve(hide, false).filter((id) => !on.includes(id))
  if (exclusive) off = visibleLayers(ctx).filter((l) => !l.always && !on.includes(l.id)).map((l) => l.id)
  if (!on.length && !off.length) return { error: '没有可以切换的图层', ignored }
  const name = (id) => ctx.layers.find((l) => l.id === id).name
  return {
    result: { ok: true, shown: on.map(name), hidden: exclusive ? `除 ${on.map(name).join('、') || '底座'} 外全部关闭` : off.map(name), ...(ignored.length && { ignored }) },
    action: { type: 'set_layers', show: on, hide: off },
  }
}

function alarmView(e, ctx, now) {
  const d = eventDistrict(e)
  return {
    id: e.id,
    level: e.level === 'bad' ? '紧急' : '一般',
    source: SOURCE_NAMES[e.source] ?? e.source,
    text: e.text,
    status: STATUS_META[e.status]?.label ?? e.status,
    dept: e.dept ? (DEPT_MAP[e.dept]?.name ?? e.dept) : null,
    district: d ? districtName(ctx, d) : null,
    time: e.time,
    deadline: e.deadline ?? null,
    overdue: isOverdue(e, now),
  }
}

export function filterAlarms(ctx, { scope = 'active', level = 'any', district = '', source = 'any' } = {}) {
  const now = ctx.now ?? Date.now()
  return ctx.events
    .filter((e) => {
      if (!isAlarm(e)) return false
      if (scope === 'active' && !isActive(e)) return false
      if (scope === 'overdue' && !isOverdue(e, now)) return false
      if (level !== 'any' && e.level !== level) return false
      if (source !== 'any' && e.source !== source) return false
      if (district && eventDistrict(e) !== district) return false
      return true
    })
    .sort((a, b) => b.time.localeCompare(a.time))
}

function queryAlarms(input, ctx) {
  const scope = oneOf(input.scope ?? 'active', 'scope', ['active', 'overdue', 'all'])
  const level = oneOf(input.level ?? 'any', 'level', ['any', 'warn', 'bad'])
  const source = oneOf(input.source ?? 'any', 'source', ['any', ...ALARM_SOURCES])
  let district = str(input.district ?? '', 'district')
  if (district) {
    const d = findBy(ctx.districts, district)
    if (!d) return { error: `没有片区「${district}」`, candidates: ctx.districts.map((x) => `${x.id}（${x.name}）`) }
    district = d.id
  }
  const limit = Math.min(MAX_ALARMS, Math.max(1, Math.round(Number(input.limit) || 10)))
  const now = ctx.now ?? Date.now()
  const all = filterAlarms(ctx, { scope, level, district, source })
  return {
    result: {
      queriedAt: new Date(now).toISOString(),
      filter: { scope, level, district: district ? districtName(ctx, district) : '全域', source: source === 'any' ? '全部' : SOURCE_NAMES[source] },
      total: all.length,
      bad: all.filter((e) => e.level === 'bad').length,
      warn: all.filter((e) => e.level === 'warn').length,
      overdue: all.filter((e) => isOverdue(e, now)).length,
      items: all.slice(0, limit).map((e) => alarmView(e, ctx, now)),
    },
  }
}

/** 需要关注的告警：超时优先，其次紧急，再按时间 */
function priorityAlarms(list, now) {
  const rank = (e) => (isOverdue(e, now) ? 0 : e.level === 'bad' ? 1 : 2)
  return [...list].sort((a, b) => rank(a) - rank(b) || b.time.localeCompare(a.time))
}

const FOCUS_KEYS = {
  traffic: ['congestion', 'vehicles'],
  environment: ['aqi'],
  tourism: ['visitors'],
}
const FOCUS_SOURCES = { traffic: ['traffic'], environment: ['environment'], tourism: ['tourism'] }

function generateBrief(input, ctx) {
  const now = ctx.now ?? Date.now()
  const scopeKey = str(input.scope ?? 'city', 'scope')
  const focus = oneOf(input.focus ?? 'overall', 'focus', ['overall', 'alarms', 'traffic', 'environment', 'tourism'])
  const isCity = !scopeKey || lc(scopeKey) === 'city' || scopeKey === '全域'
  const d = isCity ? null : findBy(ctx.districts, scopeKey)
  if (!isCity && !d) return { error: `没有片区「${scopeKey}」`, candidates: ctx.districts.map((x) => `${x.id}（${x.name}）`) }

  const m = ctx.metrics ?? {}
  const metrics = ctx.cards
    .filter((c) => !c.hidden && typeof m[c.key] === 'number')
    .map((c) => ({ key: c.key, name: c.label, value: `${formatCard(c, m[c.key])}${c.unit ? ' ' + c.unit : ''}` }))
  const extra = { energy: ['今日综合能耗', '万 kWh'], visitors: ['景区实时客流', '万人次'], disposalRate: ['近 24 小时事件处置率', '%'] }
  for (const [k, [name, unit]] of Object.entries(extra)) {
    if (typeof m[k] === 'number' && !metrics.some((x) => x.key === k)) metrics.push({ key: k, name, value: `${m[k]} ${unit}` })
  }

  let active = filterAlarms(ctx, { scope: 'active', district: d?.id ?? '' })
  if (FOCUS_SOURCES[focus]) active = active.filter((e) => FOCUS_SOURCES[focus].includes(e.source))
  const stats = alarmStats(ctx.events, now)
  const bySource = {}
  for (const e of active) bySource[SOURCE_NAMES[e.source] ?? e.source] = (bySource[SOURCE_NAMES[e.source] ?? e.source] ?? 0) + 1

  return {
    result: {
      generatedAt: new Date(now).toISOString(),
      scope: d ? d.name : SCOPE_ALL,
      focus,
      metrics: (FOCUS_KEYS[focus] ? metrics.filter((x) => FOCUS_KEYS[focus].includes(x.key)) : metrics).map(({ key: _k, ...x }) => x),
      alarms: {
        active: active.length,
        bad: active.filter((e) => e.level === 'bad').length,
        overdue: active.filter((e) => isOverdue(e, now)).length,
        bySource,
        cityWide: { active: stats.alarms, overdue: stats.overdue, disposalRate24h: stats.disposalRate },
        attention: priorityAlarms(active, now).slice(0, 5).map((e) => alarmView(e, ctx, now)),
      },
      ...(d && { district: { name: d.name, area: d.area, population: d.population, intro: d.intro, metrics: (d.metrics ?? []).map((x) => `${x.label} ${x.value}${x.unit ? ' ' + x.unit : ''}`) } }),
    },
    action: { type: 'brief', scope: d ? d.name : SCOPE_ALL },
  }
}

const EXECUTORS = { fly_to: flyTo, set_layers: setLayers, query_alarms: queryAlarms, generate_brief: generateBrief }

/**
 * 执行一个工具调用。
 * 返回 { result, action? }；目标找不到等业务错误返回 { error, ... }，调用方作为 is_error 的 tool_result 交回模型，让它换个目标或向用户说明。
 */
export function executeTool(name, input, ctx) {
  const fn = EXECUTORS[name]
  if (!fn) return { error: `未知工具 ${name}` }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: '工具参数应为对象' }
  try {
    return fn(input, ctx)
  } catch (e) {
    if (e instanceof ToolInputError) return { error: e.message }
    throw e
  }
}

/* ------------------------------------------------------------------ *
 * 系统提示
 * ------------------------------------------------------------------ */
const RULES = `你是${CITY_PKG.city}${CITY_PKG.name}三维城市运行平台的 AI 助手，嵌在指挥大屏的侧边面板里。使用者是值班员、领导和各部门处置人员。

你可以：
- 用 fly_to 把镜头飞到地标、片区、告警点位，或回到全域；
- 用 set_layers 打开、关闭图层，或「只看」某几个图层；
- 用 query_alarms 查询实时告警；
- 用 generate_brief 取数，然后撰写城市运行简报。

要求：
- 用简体中文回答。面板很窄，除简报外的回复不超过三句话，不用表格。
- 所有数字、告警内容都来自工具结果，不要编造；查不到就直说查不到。
- 操作类请求直接调用工具完成，完成后用一句话说明做了什么。目标不在目录里时，说明没有找到，并给出最接近的一两个。
- 一句话里有多个操作（例如「去古城，只看文旅和告警」）时，一次把需要的工具都调用完。
- 简报格式：第一行是标题，接着一句话总体判断；然后分「核心指标」「需要关注」「建议」三段，每段 2–4 条要点；需要关注的告警写明编号、部门和是否超时；全文不超过 350 字。
- 你只能看和操作大屏，不能派单、办结告警，也不能修改配置。用户提出这类要求时，告诉他到「处置中心」面板或配置后台操作。
- 页面上下文（当前视角、已开图层）会附在用户消息前，用来理解「这里」「刚才那个」之类的指代。`

/** 目录：地标 / 片区 / 图层的 id 与名称。配置后台改了名称、新增了地标，下一轮对话就能用上 */
export function buildCatalog(ctx) {
  const dn = Object.fromEntries(ctx.districts.map((d) => [d.id, d.name]))
  const lines = ['## 片区（id：名称）', ...ctx.districts.map((d) => `- ${d.id}：${d.name}`)]
  lines.push('', '## 地标（id：名称 · 所在片区）', ...ctx.landmarks.map((l) => `- ${l.id}：${l.name} · ${dn[l.district] ?? '—'}`))
  lines.push(
    '',
    '## 图层（id：名称）',
    ...visibleLayers(ctx).map((l) => `- ${l.id}：${l.name}${l.always ? '（底座，常开）' : ''}`),
  )
  lines.push('', `## 告警来源（source）`, ALARM_SOURCES.map((s) => `${s}=${SOURCE_NAMES[s]}`).join('，'))
  return lines.join('\n')
}

export function buildSystemPrompt(ctx) {
  return [
    { type: 'text', text: RULES },
    { type: 'text', text: buildCatalog(ctx) },
  ]
}

/** 前端随消息带来的页面状态 → 一段文字（不可信：只用于理解指代，校验仍以服务端数据为准） */
export function describeView(view, ctx) {
  if (!view || typeof view !== 'object') return ''
  const parts = []
  const level = { city: '全域总览', district: '片区', entity: '单体详情', gis: '行政区划全景' }[view.level]
  if (level) parts.push(`视角：${level}`)
  if (typeof view.district === 'string' && view.district) parts.push(`当前片区：${districtName(ctx, view.district)}`)
  if (typeof view.selected === 'string' && view.selected) parts.push(`选中：${view.selected.slice(0, 60)}`)
  if (Array.isArray(view.layers)) {
    const names = view.layers.map((id) => ctx.layers.find((l) => l.id === id)?.name).filter(Boolean)
    parts.push(`已开图层：${names.join('、') || '无'}`)
  }
  return parts.length ? `［页面上下文］${parts.join('；')}` : ''
}

/* ------------------------------------------------------------------ *
 * 离线模式：没有配置 API Key（或前端 mock 模式）时，用关键词解析几类常用指令。
 * 能力有限，但保证演示环境、内网无外网时助手仍可用；回复里会注明是离线模式。
 * ------------------------------------------------------------------ */
const LAYER_ALIASES = {
  gis: ['行政区划', '区划', 'gis', '边界'],
  roads: ['路网', '道路'],
  buildings: ['建筑', '楼宇'],
  traffic: ['交通流量', '交通'],
  tourism: ['文旅', '景区', '旅游'],
  security: ['安防', '监控'],
  incidents: ['事件处置', '事件', '告警点'],
  energy: ['能源管网', '能源', '电网'],
  environment: ['生态环境', '环境', '空气'],
  network: ['数据链路', '链路', '网络'],
  underground: ['地下管线', '管线', '地下'],
  energyHeat: ['能耗'],
  population: ['人口密度', '人口', '热力'],
  trafficOD: ['交通流动', 'od', '出行'],
}

function mentionedLayers(text, ctx) {
  const t = lc(text)
  const out = []
  for (const l of ctx.layers) {
    const names = [lc(l.name), ...(LAYER_ALIASES[l.id] ?? [])]
    const hit = names.find((n) => n && t.includes(n))
    if (hit) out.push({ id: l.id, hit })
  }
  // 「交通流动」同时命中 traffic 的「交通」时，去掉被更长匹配包含的那个
  return out.filter((a) => !out.some((b) => b !== a && b.hit.length > a.hit.length && b.hit.includes(a.hit))).map((x) => x.id)
}

// 片区 / 地标的口头叫法（离线模式用）来自城市包的 aliases 字段。
// ctx 里的片区是合并过后台配置的副本，不一定带 aliases，所以按 id 再查一次城市包
const ALIASES = Object.fromEntries([...CITY_PKG.districts, ...CITY_PKG.landmarks].filter((x) => x.aliases).map((x) => [x.id, x.aliases]))

function shortNames(x) {
  const n = x.name.replace(/[（(].*?[)）]/g, '').split(/\s*·\s*/)[0]
  return [x.name, n, x.short, n.replace(CITY_PREFIX, ''), ...(x.aliases ?? ALIASES[x.id] ?? [])].filter((s) => s && s.length >= 2)
}
function mentioned(list, text) {
  let best = null
  for (const x of list) {
    for (const n of shortNames(x)) if (text.includes(n) && (!best || n.length > best.len)) best = { x, len: n.length }
  }
  return best?.x ?? null
}

const fmtTime = (iso) => {
  const d = new Date(iso)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function briefText(r) {
  const a = r.alarms
  const tone = a.overdue ? `有 ${a.overdue} 起告警超时未办结，需要督办。` : a.bad ? `有 ${a.bad} 起紧急告警在处置中。` : '整体运行平稳。'
  const lines = [`【${r.scope} 运行简报】${fmtTime(r.generatedAt)}`, tone, '', '核心指标']
  const ms = r.district ? r.district.metrics.slice(0, 4) : r.metrics.slice(0, 6).map((m) => `${m.name} ${m.value}`)
  if (r.district) lines.push(`· 面积 ${r.district.area}，人口 ${r.district.population}`)
  for (const m of ms) lines.push(`· ${m}`)
  lines.push('', '需要关注')
  if (!a.attention.length) lines.push('· 暂无未办结告警')
  for (const e of a.attention.slice(0, 4)) lines.push(`· [${e.level}] ${e.text}（${e.id}，${e.dept ?? '待派单'}${e.overdue ? '，已超时' : ''}）`)
  lines.push('', '建议')
  if (a.overdue) lines.push('· 对超时告警逐条督办，必要时升级处置')
  if (a.bad) lines.push('· 紧急告警保持现场联动，办结后及时核查')
  lines.push(`· 近 24 小时处置率 ${a.cityWide.disposalRate24h}%`)
  return lines.join('\n')
}

/**
 * 离线解析。返回 { reply, actions, tools } —— 和在线模式的接口返回值形状一致。
 * 支持：飞到地标 / 片区 / 全域；开关、只看图层；查告警（超时 / 紧急 / 某片区）；生成简报。
 */
export function planOffline(message, ctx) {
  const text = String(message ?? '').trim()
  const t = lc(text)
  const actions = []
  const tools = []
  const run = (name, input) => {
    tools.push(name)
    const r = executeTool(name, input, ctx)
    if (r.action) actions.push(r.action)
    return r
  }
  const replies = []

  const district = mentioned(ctx.districts, text)
  const landmark = mentioned(ctx.landmarks, text)

  // 图层
  const layers = mentionedLayers(text, ctx)
  const only = /只看|只显示|只保留|仅显示|仅看/.test(t)
  const off = /关闭|关掉|关上|隐藏|不看|去掉/.test(t)
  const on = /打开|开启|显示|展示|加上|叠加/.test(t)
  if (layers.length && (only || off || on || t.includes('图层'))) {
    const r = run('set_layers', { show: off && !only ? [] : layers, hide: off && !only ? layers : [], exclusive: only })
    if (r.error) replies.push(r.ignored?.length ? r.ignored.map((x) => `${x.layer}${x.reason}`).join('；') : r.error)
    else replies.push(only ? `已切换为只看：${r.result.shown.join('、')}。` : off ? `已关闭：${r.result.hidden.join('、')}。` : `已打开：${r.result.shown.join('、')}。`)
  }

  // 简报
  if (/简报|日报|汇报|报告|运行情况|总结/.test(t)) {
    const r = run('generate_brief', { scope: district?.id ?? 'city', focus: 'overall' })
    replies.push(briefText(r.result))
    return { reply: replies.join('\n'), actions, tools, offline: true }
  }

  // 告警
  if (/告警|报警|警情|事件|超时|工单/.test(t) && !(layers.includes('incidents') && actions.length)) {
    const scope = /超时|逾期/.test(t) ? 'overdue' : /全部|所有|历史|已办结/.test(t) ? 'all' : 'active'
    const level = /紧急|严重|重大/.test(t) ? 'bad' : 'any'
    const r = run('query_alarms', { scope, level, district: district?.id ?? '', source: 'any', limit: 5 })
    const q = r.result
    const what = `${q.filter.district}${scope === 'overdue' ? '超时未办结' : scope === 'all' ? '' : '未办结'}${level === 'bad' ? '紧急' : ''}告警`
    if (!q.total) replies.push(`${what}：暂无。`)
    else {
      replies.push(`${what}共 ${q.total} 起（紧急 ${q.bad}、超时 ${q.overdue}）：`)
      for (const e of q.items.slice(0, 5)) replies.push(`· [${e.level}] ${e.text}（${e.status}${e.overdue ? '，超时' : ''}）`)
      if (/去|飞|定位|看看|带我/.test(t)) {
        const target = q.items[0]
        run('fly_to', { target_type: 'alarm', target_id: target.id })
        replies.push(`已定位到第一起：${target.text}。`)
      }
    }
    return { reply: replies.join('\n'), actions, tools, offline: true }
  }

  // 镜头
  if (/全域|全城|总览|回到首页|复位/.test(t)) {
    run('fly_to', { target_type: 'city', target_id: '' })
    replies.push('已回到全域总览。')
  } else if (landmark) {
    run('fly_to', { target_type: 'landmark', target_id: landmark.id })
    replies.push(`已飞到${landmark.name}。`)
  } else if (district) {
    run('fly_to', { target_type: 'district', target_id: district.id })
    replies.push(`已进入${district.name}。`)
  }

  if (!replies.length) {
    replies.push(
      `离线模式只支持几类常用指令，例如：「${assistantSuggestions()[0]}」「进入${DISTRICTS_HINT}」「只看交通和事件处置」「关闭人口密度」「有哪些超时告警」「生成运行简报」。`,
    )
  }
  return { reply: replies.join('\n'), actions, tools, offline: true }
}
