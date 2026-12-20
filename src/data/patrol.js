/**
 * 移动端巡查（阶段 7）：现场上报、照片附件的共用规则（前端 mock、后端共用，不依赖浏览器）。
 *
 * 上报的事件和其他来源的告警完全一样，进入「待派单」走阶段 2 的处置流程：
 *   巡查员上报 → 值班员派单 → 处置员签收 → 现场处置、拍照回传 → 值班员核查 → 办结
 *
 * 弱网重试：事件 id 由手机端生成（patrol-<时间>-<随机>），同一个人重复提交同一个 id 视为同一次上报，
 * 返回已有记录，不会重复建单。附件 id 是内容的 SHA-256 前缀，重复上传同一张照片也不会多存。
 */
import { WorkflowError, deadlineFor } from './workflow.js'
import { canReport } from './roles.js'

export const PATROL_SOURCE = 'patrol'

/** 附件限制：手机端先压缩到长边 1600px 的 JPEG，通常 200~500 KB */
export const ATTACHMENT_LIMITS = {
  maxBytes: 2 * 1024 * 1024,
  perStep: 6,
  mimes: ['image/jpeg', 'image/png', 'image/webp'],
}

export const PATROL_ID_RE = /^patrol-[A-Za-z0-9_.:-]{6,56}$/
export const ATTACHMENT_ID_RE = /^[a-f0-9]{32}$/

export function newPatrolId(now = Date.now(), rand = Math.random) {
  const r = Math.floor(rand() * 36 ** 6).toString(36).padStart(6, '0')
  return `patrol-${now.toString(36)}-${r}`
}

/**
 * 按文件头判断图片类型（不信任客户端声明的 mime）。
 * 返回 mime 或 null。
 */
export function sniffImage(bytes) {
  const b = bytes
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return null
}

/** 位置是否合理：经纬度范围 + 精度（米）非负 */
export function validLocation(loc) {
  if (!loc || !Array.isArray(loc.lnglat) || loc.lnglat.length !== 2) return false
  const [lng, lat] = loc.lnglat
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) return false
  return loc.accuracy === undefined || (Number.isFinite(loc.accuracy) && loc.accuracy >= 0)
}

/**
 * 由上报内容生成事件记录。
 *   input  { id, level, text, lnglat?, pos?, attachments?, location? }
 *   user   { id, name, role, dept? }
 * lnglat / pos 二选一（normalize 时补齐另一个）；都没有时用 location.lnglat（手机定位）。
 * 无权限或缺参数抛 WorkflowError。
 */
export function buildReport(input, user, now = Date.now()) {
  if (!canReport(user)) throw new WorkflowError('forbidden', '当前账号不能上报事件')
  if (!PATROL_ID_RE.test(input.id ?? '')) throw new WorkflowError('missing_param', '上报编号格式不对')
  if (!['warn', 'bad'].includes(input.level)) throw new WorkflowError('missing_param', '请选择紧急程度')
  const text = input.text?.trim()
  if (!text) throw new WorkflowError('missing_param', '请填写事件描述')
  if (input.location && !validLocation(input.location)) throw new WorkflowError('missing_param', '定位数据无效')
  const lnglat = input.lnglat ?? (input.pos ? undefined : input.location?.lnglat)
  if (!lnglat && !input.pos) throw new WorkflowError('missing_param', '请定位或在地图上选点')

  const at = new Date(now).toISOString()
  const attachments = input.attachments ?? []
  const ev = {
    id: input.id,
    time: at,
    level: input.level,
    source: PATROL_SOURCE,
    text,
    status: 'reported',
    reporter: { id: user.id, name: user.name, ...(user.dept && { dept: user.dept }) },
    ...(lnglat && { lnglat }),
    ...(input.pos && !lnglat && { pos: input.pos }),
    history: [
      {
        at,
        action: 'report',
        to: 'reported',
        actor: user.name,
        actorId: user.id,
        role: user.role,
        ...(attachments.length && { attachments: [...attachments] }),
        ...(input.location && { location: input.location }),
      },
    ],
    manual: true,
  }
  ev.deadline = deadlineFor(ev)
  return ev
}

/** 本次重试是否就是已存在的那条上报（同一个人、同一个 id） */
export const isSameReport = (existing, user) => existing?.reporter?.id === user.id

/** 事件时间线上引用过的全部附件 id（按出现顺序去重） */
export function eventAttachments(e) {
  const out = []
  for (const h of e?.history ?? []) for (const id of h.attachments ?? []) if (!out.includes(id)) out.push(id)
  return out
}
