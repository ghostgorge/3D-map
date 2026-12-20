/**
 * 事件处置状态机（前端、后端、模拟器共用）
 *
 *   上报 reported ──派单──▶ 已派单 dispatched ──签收──▶ 处置中 processing ──提交──▶ 待核查 reviewing ──通过──▶ 已办结 closed
 *      │                       │                                                   │
 *      └──无效──▶ closed        └──退回──▶ reported                                  └──驳回──▶ processing
 *
 * 只有 level 为 warn / bad 的事件走这套流程；info 事件是运行动态，直接 closed。
 * 服务端是唯一的裁决方：前端只用 availableActions 决定显示哪些按钮，真正的流转以服务端返回为准。
 *
 * 本文件不依赖浏览器或 Vue。
 */
import { DEPT_MAP, SLA_MS } from './org.js'

export const STATUSES = ['reported', 'dispatched', 'processing', 'reviewing', 'closed']

export const STATUS_META = {
  reported: { label: '待派单', color: '#ff5c7a' },
  dispatched: { label: '已派单', color: '#ffb454' },
  processing: { label: '处置中', color: '#ffd35c' },
  reviewing: { label: '待核查', color: '#b48cff' },
  closed: { label: '已办结', color: '#39f0c3' },
}

/**
 * 动作定义
 *   from   允许的起始状态
 *   to     目标状态
 *   needs  必填参数
 */
export const ACTIONS = {
  dispatch: { label: '派单', from: ['reported'], to: 'dispatched', needs: ['dept'] },
  dismiss: { label: '无效结案', from: ['reported'], to: 'closed', needs: ['note'], danger: true },
  accept: { label: '签收', from: ['dispatched'], to: 'processing' },
  return: { label: '退回', from: ['dispatched'], to: 'reported', needs: ['note'], danger: true },
  submit: { label: '提交办结', from: ['processing'], to: 'reviewing', needs: ['note'] },
  approve: { label: '核查通过', from: ['reviewing'], to: 'closed' },
  reject: { label: '驳回重办', from: ['reviewing'], to: 'processing', needs: ['note'], danger: true },
}

export class WorkflowError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export const isAlarm = (e) => e.level === 'warn' || e.level === 'bad'
export const isActive = (e) => isAlarm(e) && e.status !== 'closed'

/**
 * 兼容阶段 1 的 open / closed 两态：open 视为刚上报。
 * 外部系统仍然可以只推 open / closed。
 */
export function normalizeStatus(e) {
  if (!isAlarm(e)) return 'closed'
  if (!e.status || e.status === 'open') return 'reported'
  return e.status
}

export function availableActions(e) {
  if (!isAlarm(e)) return []
  return Object.entries(ACTIONS)
    .filter(([, a]) => a.from.includes(e.status))
    .map(([id, a]) => ({ id, ...a }))
}

export function deadlineFor(e) {
  const sla = SLA_MS[e.level]
  return sla ? new Date(Date.parse(e.time) + sla).toISOString() : null
}

export function isOverdue(e, now = Date.now()) {
  return isActive(e) && !!e.deadline && Date.parse(e.deadline) < now
}

/**
 * 执行一个动作，返回新的事件记录（不修改入参）。
 * 这里只校验流转是否合法；「这个人有没有权限」由 roles.js 的 denyReason 判断。
 * 非法流转抛 WorkflowError：code 为 unknown_action / not_alarm / bad_transition / missing_param / bad_dept。
 * attachments / location 原样记到这一步的时间线上（附件是否存在、归谁由服务端校验）。
 */
export function applyAction(e, action, { dept, note, actor = '值班员', actorId, role, attachments, location, now = Date.now() } = {}) {
  const def = ACTIONS[action]
  if (!def) throw new WorkflowError('unknown_action', `未知动作：${action}`)
  if (!isAlarm(e)) throw new WorkflowError('not_alarm', '运行动态（info）不走处置流程')
  if (!def.from.includes(e.status)) {
    const cur = STATUS_META[e.status]?.label ?? e.status
    throw new WorkflowError('bad_transition', `「${cur}」状态下不能执行「${def.label}」`)
  }
  const params = { dept, note: note?.trim() }
  for (const k of def.needs ?? []) {
    if (!params[k]) throw new WorkflowError('missing_param', `「${def.label}」需要填写 ${k === 'dept' ? '处置部门' : '处理意见'}`)
  }
  if (dept && !DEPT_MAP[dept]) throw new WorkflowError('bad_dept', `未知部门：${dept}`)

  const at = new Date(now).toISOString()
  const next = {
    ...e,
    status: def.to,
    history: [
      ...(e.history ?? []),
      {
        at,
        action,
        from: e.status,
        to: def.to,
        actor,
        // 登录用户操作时由服务端填入，用于审计；模拟器和旧数据没有
        ...(actorId && { actorId }),
        ...(role && { role }),
        ...(dept && { dept }),
        ...(params.note && { note: params.note }),
        // 移动端回传（阶段 7）：现场照片的附件 id、操作时的位置 { lnglat, accuracy? }
        ...(attachments?.length && { attachments: [...attachments] }),
        ...(location && { location }),
      },
    ],
  }
  if (action === 'dispatch') next.dept = dept
  if (action === 'return') delete next.dept
  if (def.to === 'closed') next.closedAt = at
  else delete next.closedAt
  return next
}

/**
 * 外部系统直接改了状态（例如 12345 系统自己的工单流转同步过来），
 * 在时间线上补一条 sync 记录，保证时间线完整。
 */
export function recordSync(prev, next, now = Date.now()) {
  if (!prev || prev.status === next.status) return next
  // 调用方自己带了更长的时间线、且最后一步就是这次的目标状态：说明已经记过了
  const last = next.history?.at(-1)
  if (last?.to === next.status && next.history.length > (prev.history?.length ?? 0)) return next
  const at = new Date(now).toISOString()
  const out = {
    ...next,
    history: [...(next.history ?? prev.history ?? []), { at, action: 'sync', from: prev.status, to: next.status, actor: next.source ?? '外部系统' }],
  }
  if (out.status === 'closed') out.closedAt ??= at
  return out
}

/** 告警统计：顶栏「实时告警」与右侧「事件处置率」 */
export function alarmStats(events, now = Date.now()) {
  const dayAgo = now - 24 * 3600_000
  let active = 0
  let overdue = 0
  let recent = 0
  let recentClosed = 0
  for (const e of events) {
    if (!isAlarm(e)) continue
    if (e.status !== 'closed') active++
    if (isOverdue(e, now)) overdue++
    if (Date.parse(e.time) >= dayAgo) {
      recent++
      if (e.status === 'closed') recentClosed++
    }
  }
  // 近 24 小时没有告警时处置率记 100%
  const disposalRate = recent ? +((recentClosed / recent) * 100).toFixed(1) : 100
  return { alarms: active, overdue, disposalRate }
}
