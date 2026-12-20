/**
 * HTTP / WebSocket 接口。接口契约见 docs/API.md。
 *
 * 三类调用方，三种鉴权：
 *   浏览器用户   登录 Cookie（见 auth/index.js），按角色控制
 *   外部系统     Authorization: Bearer <INGEST_TOKEN>，只能用 ingest 写接口和工单流转
 *   匿名         只有 /health、/auth/config、/auth/login；PUBLIC_READ=1 时读接口也开放
 *
 *   GET    /api/v1/health                   公开
 *   POST   /api/v1/auth/login | logout      登录 / 退出
 *   GET    /api/v1/auth/me                  当前用户
 *   POST   /api/v1/auth/password            修改自己的口令
 *   GET    /api/v1/snapshot                 读（登录）
 *   GET    /api/v1/metrics                  读（登录）
 *   GET    /api/v1/:collection[/:id]        读（登录）
 *   GET    /api/v1/workflow                 读（登录）
 *   WS     /api/v1/stream                   读（登录）
 *   POST   /api/v1/events/:id/actions       工单流转（按角色，或 INGEST_TOKEN）
 *   PUT / PATCH / DELETE  /api/v1/...       ingest（INGEST_TOKEN）
 *   GET    /api/v1/config                   站点配置覆盖项（登录；快照里也带）
 *   PUT / DELETE  /api/v1/config/:kind/:id 配置后台（管理员），见 configRoutes.js
 *   /api/v1/users, /api/v1/audit            管理员
 *   /_AMapService/*                          高德安全密钥代理（登录）
 *   /api/v1/assistant/*                      AI 城市助手（登录），见 assistant.js
 *   POST   /api/v1/events/report            移动端巡查上报（登录，按角色），见 patrolRoutes.js
 *   POST   /api/v1/attachments              上传现场照片（登录）
 *   GET    /api/v1/attachments/:id          读取照片（读）
 */
import { timingSafeEqual } from 'node:crypto'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import websocket from '@fastify/websocket'

import { ACTIONS, STATUSES, STATUS_META, WorkflowError } from '../../src/data/workflow.js'
import { DEPARTMENTS, SLA_MS } from '../../src/data/org.js'
import { COLLECTIONS, itemSchema } from './collections.js'
import { createHub } from './hub.js'
import { createService } from './service.js'
import { setupConfigRoutes } from './configRoutes.js'
import { setupAuth } from './auth/index.js'
import { setupAmapProxy } from './amapProxy.js'
import { assistantMode, setupAssistantRoutes } from './assistant.js'
import { attachmentsSchema, locationSchema, setupPatrolRoutes } from './patrolRoutes.js'

const MAX_BATCH = 1000

export async function buildApp({ repo, config, logger = true }) {
  const app = Fastify({ logger, bodyLimit: 2 * 1024 * 1024, trustProxy: !!config.trustProxy })
  const hub = createHub(app.log)
  const service = createService({ repo, hub, snapshotEvents: config.snapshotEvents })
  app.decorate('service', service)
  app.decorate('hub', hub)

  if (config.corsOrigin) {
    // 跨域时要带上 Cookie，必须指定具体来源（不能是 *）
    await app.register(cors, { origin: config.corsOrigin.split(',').map((s) => s.trim()), credentials: true })
  }
  await app.register(websocket)
  await setupAuth(app, { repo, config, hub })
  const { readGuard, requireUser } = app.auth

  /* ---------- 外部系统：INGEST_TOKEN ---------- */
  const expected = Buffer.from(config.ingestToken)
  function hasIngestToken(req) {
    if (!config.ingestToken) return false
    const got = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''))
    return got.length === expected.length && timingSafeEqual(got, expected)
  }
  function requireIngest(req, reply, done) {
    if (!config.ingestToken) {
      reply.code(503).send({ error: 'ingest_disabled', message: '服务端未配置 INGEST_TOKEN，写接口已关闭' })
      return
    }
    if (!hasIngestToken(req)) {
      reply.code(401).send({ error: 'unauthorized', message: '缺少或错误的 Bearer 令牌' })
      return
    }
    done()
  }
  const SYSTEM = { id: 'system', name: '外部系统', role: 'system' }

  // 外部写入全部记审计（含被拒绝的尝试）：谁、写了哪个集合、多少条、结果如何
  app.addHook('onResponse', async (req, reply) => {
    if (req.routeOptions.config?.audit !== 'ingest') return
    const items = req.body?.items
    await app.audit(req, {
      action: `ingest.${req.method.toLowerCase()}`,
      target: req.routeOptions.url.replace('/api/v1/', '').replace(':collection', req.params?.collection ?? '').replace(':id', req.params?.id ?? ''),
      ok: reply.statusCode < 400,
      actor: SYSTEM,
      detail: { status: reply.statusCode, ...(Array.isArray(items) && { count: items.length }) },
    })
  })
  const ingest = { preHandler: requireIngest, config: { audit: 'ingest' } }

  const colParam = {
    type: 'object',
    required: ['collection'],
    properties: { collection: { enum: COLLECTIONS }, id: { type: 'string' } },
  }

  /* ---------- 公开 ---------- */
  app.get('/api/v1/health', async () => ({
    ok: true,
    repo: repo.kind,
    simulate: config.simulate,
    ingest: !!config.ingestToken,
    publicRead: !!config.publicRead,
    actionsRequireToken: !!config.actionsRequireToken,
    amapProxy: !!config.amapSecurityCode,
    assistant: assistantMode(config),
    clients: hub.size,
    time: new Date().toISOString(),
  }))

  /* ---------- 读接口（默认需要登录） ---------- */
  app.get('/api/v1/snapshot', { preHandler: readGuard }, async () => service.snapshot())

  app.get('/api/v1/metrics', { preHandler: readGuard }, async () => repo.getMetrics())

  app.get('/api/v1/workflow', { preHandler: readGuard }, async () => ({
    statuses: STATUSES.map((id) => ({ id, ...STATUS_META[id] })),
    actions: Object.entries(ACTIONS).map(([id, a]) => ({ id, ...a })),
    departments: DEPARTMENTS,
    slaMs: SLA_MS,
  }))

  app.get(
    '/api/v1/:collection',
    {
      preHandler: readGuard,
      schema: {
        params: colParam,
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 2000 },
            level: { enum: ['info', 'warn', 'bad'] },
            // 可以逗号分隔多个状态，如 reported,dispatched
            status: { type: 'string', pattern: `^(${STATUSES.join('|')})(,(${STATUSES.join('|')}))*$` },
            active: { type: 'boolean' },
            since: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    async (req) => {
      const q = { ...req.query }
      if (req.params.collection === 'events') q.limit ??= 100
      return { items: await repo.list(req.params.collection, q) }
    },
  )

  app.get('/api/v1/:collection/:id', { preHandler: readGuard, schema: { params: colParam } }, async (req, reply) => {
    const item = await repo.get(req.params.collection, req.params.id)
    if (!item) return reply.code(404).send({ error: 'not_found' })
    return item
  })

  /* ---------- 工单流转 ---------- */
  const ERR_CODE = { not_found: 404, forbidden: 403, bad_transition: 409, not_alarm: 409 }
  setupPatrolRoutes(app, { repo, service, readGuard, requireUser })
  app.post(
    '/api/v1/events/:id/actions',
    {
      preHandler: async (req, reply) => {
        // 后台系统：持 INGEST_TOKEN，可执行全部动作，actor 名称由请求指定
        if (hasIngestToken(req)) {
          req.actor = { ...SYSTEM, name: req.body?.actor || SYSTEM.name }
          return
        }
        if (config.actionsRequireToken) {
          return reply.code(403).send({ error: 'forbidden', message: '本平台配置为工单以外部系统为准，界面只读' })
        }
        await requireUser(req, reply)
        if (reply.sent) return reply
        req.actor = req.currentUser
      },
      schema: {
        body: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { enum: Object.keys(ACTIONS) },
            dept: { type: 'string' },
            note: { type: 'string', maxLength: 500 },
            // 只对后台系统生效；登录用户的操作人一律取自登录身份，不能冒名
            actor: { type: 'string', maxLength: 40 },
            // 移动端回传（阶段 7）：先 POST /attachments 拿到 id；location 为操作时的位置
            attachments: attachmentsSchema,
            location: locationSchema,
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const { action, actor: _ignored, ...params } = req.body
      const target = req.params.id
      try {
        await app.patrol.checkAttachments(params.attachments, req.actor, target)
        const saved = await service.act(target, action, params, req.actor)
        await app.patrol.link(params.attachments, target)
        const step = saved.history.at(-1)
        await app.audit(req, {
          action: `incident.${action}`,
          target,
          actor: req.actor,
          detail: { from: step.from, to: step.to, ...(params.dept && { dept: params.dept }), ...(params.attachments?.length && { photos: params.attachments.length }) },
        })
        return saved
      } catch (e) {
        if (!(e instanceof WorkflowError)) throw e
        await app.audit(req, { action: `incident.${action}`, target, actor: req.actor, ok: false, detail: { error: e.code, message: e.message } })
        return reply.code(ERR_CODE[e.code] ?? 400).send({ error: e.code, message: e.message })
      }
    },
  )

  /* ---------- 写接口（ingest） ---------- */
  app.patch(
    '/api/v1/metrics',
    { ...ingest, schema: { body: { type: 'object', additionalProperties: { type: 'number' }, minProperties: 1 } } },
    async (req) => service.patchMetrics(req.body),
  )

  // 每个集合注册一条 PUT / PATCH，这样 body 的校验规则能按集合区分
  for (const col of COLLECTIONS) {
    app.put(
      `/api/v1/${col}`,
      {
        ...ingest,
        schema: {
          body: {
            type: 'object',
            required: ['items'],
            properties: { items: { type: 'array', minItems: 1, maxItems: MAX_BATCH, items: itemSchema(col) } },
          },
        },
      },
      async (req) => ({ items: await service.upsert(col, req.body.items) }),
    )

    app.patch(
      `/api/v1/${col}`,
      {
        ...ingest,
        schema: {
          body: {
            type: 'object',
            required: ['items'],
            properties: {
              items: {
                type: 'array',
                minItems: 1,
                maxItems: MAX_BATCH,
                // 部分更新只要求 id，其余字段沿用整条记录的类型约束
                items: { type: 'object', required: ['id'], properties: itemSchema(col).properties, additionalProperties: true },
              },
            },
          },
        },
      },
      async (req) => service.merge(col, req.body.items),
    )
  }

  app.delete('/api/v1/:collection/:id', { ...ingest, schema: { params: colParam } }, async (req, reply) => {
    const removed = await service.remove(req.params.collection, [req.params.id])
    if (!removed.length) return reply.code(404).send({ error: 'not_found' })
    return { removed }
  })

  /* ---------- 实时推送 ---------- */
  // 握手阶段校验登录；不通过时返回 401，浏览器端 WebSocket 会直接失败，由前端转到登录页
  app.get('/api/v1/stream', { websocket: true, preValidation: readGuard }, async (socket, req) => {
    hub.add(socket, req.currentUser ? { id: req.currentUser.id, exp: req.sessionExp } : null)
    hub.send(socket, { type: 'hello', version: 1, repo: repo.kind })
    // 每次连上都推一份完整快照，客户端断线重连不需要补消息
    hub.send(socket, { type: 'snapshot', data: await service.snapshot() })
  })

  /* ---------- 高德代理 ---------- */
  await setupAmapProxy(app, { config, guard: requireUser })
  setupConfigRoutes(app, { repo, hub, guard: readGuard, admin: app.auth.requireRole('admin') })
  // 助手会产生费用、要记到人：即使 PUBLIC_READ=1 也必须登录
  setupAssistantRoutes(app, { repo, config, guard: requireUser })

  // 超时数会随时间变化：定时重算一次，有变化才广播
  let statsTimer = null
  if (config.statsIntervalMs > 0) {
    statsTimer = setInterval(() => service.refreshStats().catch((e) => app.log.error(e)), config.statsIntervalMs)
    statsTimer.unref()
  }
  app.addHook('onReady', async () => {
    await service.refreshStats()
  })

  app.addHook('onClose', async () => {
    clearInterval(statsTimer)
    hub.close()
  })

  return app
}
