/**
 * HTTP / WebSocket 接口。接口契约见 docs/API.md。
 *
 *   GET    /api/v1/health
 *   GET    /api/v1/snapshot
 *   GET    /api/v1/metrics
 *   PATCH  /api/v1/metrics                 ← ingest
 *   GET    /api/v1/:collection
 *   GET    /api/v1/:collection/:id
 *   PUT    /api/v1/:collection             ← ingest，批量 upsert（整条替换）
 *   PATCH  /api/v1/:collection             ← ingest，批量部分更新（只改传入字段）
 *   DELETE /api/v1/:collection/:id         ← ingest
 *   GET    /api/v1/workflow                状态、动作、部门、时限定义
 *   POST   /api/v1/events/:id/actions      工单流转（派单 / 签收 / 提交 / 核查 …）
 *   WS     /api/v1/stream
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

const MAX_BATCH = 1000

export async function buildApp({ repo, config, logger = true }) {
  const app = Fastify({ logger, bodyLimit: 2 * 1024 * 1024 })
  const hub = createHub(app.log)
  const service = createService({ repo, hub, snapshotEvents: config.snapshotEvents })
  app.decorate('service', service)
  app.decorate('hub', hub)

  if (config.corsOrigin) {
    await app.register(cors, { origin: config.corsOrigin.split(',').map((s) => s.trim()) })
  }
  await app.register(websocket)

  /* ---------- 鉴权：只保护写接口 ---------- */
  const expected = Buffer.from(config.ingestToken)
  function requireIngest(req, reply, done) {
    if (!config.ingestToken) {
      reply.code(503).send({ error: 'ingest_disabled', message: '服务端未配置 INGEST_TOKEN，写接口已关闭' })
      return
    }
    const got = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''))
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      reply.code(401).send({ error: 'unauthorized', message: '缺少或错误的 Bearer 令牌' })
      return
    }
    done()
  }

  const colParam = {
    type: 'object',
    required: ['collection'],
    properties: { collection: { enum: COLLECTIONS }, id: { type: 'string' } },
  }

  /* ---------- 读接口 ---------- */
  app.get('/api/v1/health', async () => ({
    ok: true,
    repo: repo.kind,
    simulate: config.simulate,
    ingest: !!config.ingestToken,
    actionsRequireToken: !!config.actionsRequireToken,
    clients: hub.size,
    time: new Date().toISOString(),
  }))

  app.get('/api/v1/snapshot', async () => service.snapshot())

  app.get('/api/v1/metrics', async () => repo.getMetrics())

  app.get(
    '/api/v1/:collection',
    {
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

  /* ---------- 工单流转 ---------- */
  app.get('/api/v1/workflow', async () => ({
    statuses: STATUSES.map((id) => ({ id, ...STATUS_META[id] })),
    actions: Object.entries(ACTIONS).map(([id, a]) => ({ id, ...a })),
    departments: DEPARTMENTS,
    slaMs: SLA_MS,
  }))

  const ERR_CODE = { not_found: 404, bad_transition: 409, not_alarm: 409 }
  app.post(
    '/api/v1/events/:id/actions',
    {
      preHandler: config.actionsRequireToken ? requireIngest : undefined,
      schema: {
        body: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { enum: Object.keys(ACTIONS) },
            dept: { type: 'string' },
            note: { type: 'string', maxLength: 500 },
            actor: { type: 'string', maxLength: 40 },
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const { action, ...params } = req.body
      try {
        return await service.act(req.params.id, action, params)
      } catch (e) {
        if (!(e instanceof WorkflowError)) throw e
        return reply.code(ERR_CODE[e.code] ?? 400).send({ error: e.code, message: e.message })
      }
    },
  )

  app.get('/api/v1/:collection/:id', { schema: { params: colParam } }, async (req, reply) => {
    const item = await repo.get(req.params.collection, req.params.id)
    if (!item) return reply.code(404).send({ error: 'not_found' })
    return item
  })

  /* ---------- 写接口（ingest） ---------- */
  app.patch(
    '/api/v1/metrics',
    {
      preHandler: requireIngest,
      schema: { body: { type: 'object', additionalProperties: { type: 'number' }, minProperties: 1 } },
    },
    async (req) => service.patchMetrics(req.body),
  )

  // 每个集合注册一条 PUT，这样 body 的校验规则能按集合区分
  for (const col of COLLECTIONS) {
    app.put(
      `/api/v1/${col}`,
      {
        preHandler: requireIngest,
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
        preHandler: requireIngest,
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

  app.delete(
    '/api/v1/:collection/:id',
    { preHandler: requireIngest, schema: { params: colParam } },
    async (req, reply) => {
      const removed = await service.remove(req.params.collection, [req.params.id])
      if (!removed.length) return reply.code(404).send({ error: 'not_found' })
      return { removed }
    },
  )

  /* ---------- 实时推送 ---------- */
  app.get('/api/v1/stream', { websocket: true }, async (socket) => {
    hub.add(socket)
    hub.send(socket, { type: 'hello', version: 1, repo: repo.kind })
    // 每次连上都推一份完整快照，客户端断线重连不需要补消息
    hub.send(socket, { type: 'snapshot', data: await service.snapshot() })
  })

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
