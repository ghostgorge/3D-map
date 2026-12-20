/**
 * 移动端巡查接口（阶段 7）。规则见 src/data/patrol.js，接口契约见 docs/API.md「移动端巡查」。
 *
 *   POST /api/v1/attachments        上传现场照片（登录；base64 JSON，单张 ≤ 2 MB）
 *   GET  /api/v1/attachments/:id    读取照片（同读接口：登录，PUBLIC_READ=1 时公开）
 *   POST /api/v1/events/report      巡查上报新事件（值班员 / 处置员 / 管理员）
 *
 * 照片先传、单独一个请求：弱网下一张失败只重传这一张；上报、回传请求里只带附件 id。
 * 附件 id 是内容哈希，重复上传幂等；上报的事件 id 由手机端生成，重复提交幂等。
 */
import { createHash } from 'node:crypto'

import { WorkflowError } from '../../src/data/workflow.js'
import { ATTACHMENT_ID_RE, ATTACHMENT_LIMITS, PATROL_ID_RE, buildReport, isSameReport, sniffImage } from '../../src/data/patrol.js'

const ORPHAN_TTL_MS = 24 * 3600_000

export const locationSchema = {
  type: 'object',
  required: ['lnglat'],
  properties: {
    lnglat: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    // 定位精度（米），来自 navigator.geolocation
    accuracy: { type: 'number', minimum: 0 },
    // gps = 手机定位；pick = 手动在地图上选点
    by: { enum: ['gps', 'pick'] },
  },
  additionalProperties: false,
}

export const attachmentsSchema = {
  type: 'array',
  maxItems: ATTACHMENT_LIMITS.perStep,
  uniqueItems: true,
  items: { type: 'string', pattern: ATTACHMENT_ID_RE.source },
}

const ERR_CODE = { not_found: 404, forbidden: 403, conflict: 409, missing_param: 400, bad_attachment: 400 }

export function setupPatrolRoutes(app, { repo, service, readGuard, requireUser }) {
  /**
   * 校验本次要引用的附件：都存在、是本人上传的、还没挂到别的事件上。
   * 后台系统（INGEST_TOKEN）不能上传照片，只校验存在。
   */
  async function checkAttachments(ids = [], actor, eventId) {
    for (const id of ids) {
      const f = await repo.getAttachment(id)
      if (!f) throw new WorkflowError('bad_attachment', '照片还没上传成功，请重试')
      if (actor.role !== 'system' && f.uploadedBy !== actor.id) throw new WorkflowError('bad_attachment', '只能引用自己上传的照片')
      if (f.eventId && f.eventId !== eventId) throw new WorkflowError('bad_attachment', '照片已用于其他事件')
    }
  }
  app.decorate('patrol', { checkAttachments, link: (ids, eventId) => repo.linkAttachments(ids ?? [], eventId) })

  /* ---------- 上传照片 ---------- */
  app.post(
    '/api/v1/attachments',
    {
      preHandler: requireUser,
      // base64 比原文大 1/3，再留点余量
      bodyLimit: Math.ceil((ATTACHMENT_LIMITS.maxBytes * 4) / 3) + 4096,
      schema: {
        body: {
          type: 'object',
          required: ['data'],
          properties: {
            // 可带 data:image/jpeg;base64, 前缀
            data: { type: 'string', minLength: 16 },
            name: { type: 'string', maxLength: 120 },
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const user = req.currentUser
      const b64 = req.body.data.replace(/^data:[^;,]*;base64,/, '')
      const data = Buffer.from(b64, 'base64')
      const mime = sniffImage(data)
      const fail = (message) => reply.code(400).send({ error: 'bad_attachment', message })
      if (!data.length) return fail('照片数据为空')
      if (data.length > ATTACHMENT_LIMITS.maxBytes) return fail(`照片不能超过 ${ATTACHMENT_LIMITS.maxBytes / 1024 / 1024} MB`)
      if (!mime) return fail('只支持 JPEG / PNG / WebP 图片')
      const id = createHash('sha256').update(data).digest('hex').slice(0, 32)
      const saved = await repo.putAttachment({ id, mime, data, uploadedBy: user.id })
      await app.audit(req, { action: 'attachment.upload', target: id, detail: { size: data.length, mime } })
      return reply.code(201).send({ ...saved, url: `/api/v1/attachments/${id}` })
    },
  )

  /* ---------- 读取照片 ---------- */
  app.get(
    '/api/v1/attachments/:id',
    { preHandler: readGuard, schema: { params: { type: 'object', properties: { id: { type: 'string', pattern: ATTACHMENT_ID_RE.source } } } } },
    async (req, reply) => {
      const f = await repo.getAttachment(req.params.id, { withData: true })
      if (!f) return reply.code(404).send({ error: 'not_found' })
      // 内容按哈希寻址，永不改变；private：只允许浏览器缓存，不让中间代理缓存
      return reply
        .header('content-type', f.mime)
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'private, max-age=31536000, immutable')
        .header('content-security-policy', "default-src 'none'")
        .send(f.data)
    },
  )

  /* ---------- 巡查上报 ---------- */
  app.post(
    '/api/v1/events/report',
    {
      preHandler: requireUser,
      schema: {
        body: {
          type: 'object',
          required: ['id', 'level', 'text'],
          properties: {
            id: { type: 'string', pattern: PATROL_ID_RE.source },
            level: { enum: ['warn', 'bad'] },
            text: { type: 'string', minLength: 1, maxLength: 500 },
            // 事件位置：手机定位或地图选点，二选一（都不给时用 location）
            lnglat: locationSchema.properties.lnglat,
            pos: locationSchema.properties.lnglat,
            location: locationSchema,
            attachments: attachmentsSchema,
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const user = req.currentUser
      const body = req.body
      try {
        const existing = await repo.get('events', body.id)
        if (existing) {
          // 弱网重试：同一个人的同一次上报，直接返回已建好的单
          if (isSameReport(existing, user)) return reply.code(200).send(existing)
          throw new WorkflowError('conflict', '上报编号冲突，请重新提交')
        }
        const ev = buildReport(body, user)
        await checkAttachments(body.attachments, user, ev.id)
        const [saved] = await service.upsert('events', [ev], { trusted: true })
        await repo.linkAttachments(body.attachments ?? [], saved.id)
        await app.audit(req, { action: 'incident.report', target: saved.id, detail: { level: saved.level, photos: body.attachments?.length ?? 0 } })
        return reply.code(201).send(saved)
      } catch (e) {
        if (!(e instanceof WorkflowError)) throw e
        await app.audit(req, { action: 'incident.report', target: body.id, ok: false, detail: { error: e.code, message: e.message } })
        return reply.code(ERR_CODE[e.code] ?? 400).send({ error: e.code, message: e.message })
      }
    },
  )

  // 只传了照片、最终没有提交的（用户放弃、换了照片），24 小时后清理
  const purge = async () => {
    const n = await repo.purgeAttachments(new Date(Date.now() - ORPHAN_TTL_MS).toISOString()).catch((e) => app.log.error(e))
    if (n) app.log.info(`已清理 ${n} 张未提交的巡查照片`)
  }
  const timer = setInterval(purge, 3600_000)
  timer.unref()
  app.addHook('onClose', async () => clearInterval(timer))
}
