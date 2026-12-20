/**
 * 站点配置接口（阶段 4 配置后台）。格式与合并规则见 src/data/siteConfig.js。
 *
 *   GET    /api/v1/config                  覆盖项列表（大屏启动时读；快照里也带一份）
 *   GET    /api/v1/config/defaults         出厂默认值（后台「恢复默认」前对比用）
 *   PUT    /api/v1/config/:kind/:id        { data } 新增或修改；{ deleted: true } 隐藏内置项   管理员
 *   DELETE /api/v1/config/:kind/:id        删除覆盖项：内置项恢复默认，新增项被删除          管理员
 *
 * 每次修改都写审计，并通过 WebSocket 推 { type: 'config', data: { items } }，已打开的大屏随即生效。
 */
import { ID_PATTERN, KINDS, KIND_META, validateItem } from '../../src/data/siteConfig.js'
import { defaultsFor, isBuiltin } from '../../src/data/siteDefaults.js'

export function setupConfigRoutes(app, { repo, hub, guard, admin }) {
  const params = {
    type: 'object',
    required: ['kind', 'id'],
    properties: { kind: { enum: KINDS }, id: { type: 'string', pattern: ID_PATTERN.source } },
  }

  // 审计里记下条目名称，内置项只改了别的字段时也能看出是哪一条
  const nameOf = (kind, id, data) => {
    const d = defaultsFor(kind).find((x) => x.id === id)
    return data?.name ?? data?.label ?? d?.name ?? d?.label ?? id
  }

  const broadcast = async () => hub.broadcast({ type: 'config', data: { items: await repo.listConfig() } })

  app.get('/api/v1/config', { preHandler: guard }, async () => ({ items: await repo.listConfig(), kinds: KIND_META }))

  app.get('/api/v1/config/defaults', { preHandler: admin }, async () =>
    Object.fromEntries(KINDS.map((k) => [k, defaultsFor(k)])),
  )

  app.put(
    '/api/v1/config/:kind/:id',
    {
      preHandler: admin,
      schema: {
        params,
        body: {
          type: 'object',
          properties: { data: { type: 'object' }, deleted: { type: 'boolean' } },
          additionalProperties: false,
          minProperties: 1,
        },
      },
    },
    async (req, reply) => {
      const { kind, id } = req.params
      const builtin = isBuiltin(kind, id)
      const meta = KIND_META[kind]
      const fail = (message, code = 400) => {
        app.audit(req, { action: 'config.update', target: `${kind}:${id}`, ok: false, detail: { kind, id, message } })
        return reply.code(code).send({ error: 'invalid', message })
      }

      if (!builtin && !meta.canCreate) return fail(`${meta.label}不能新增，只能修改内置的条目`, 404)
      const prev = await repo.getConfig(kind, id)

      if (req.body.deleted) {
        if (!meta.canDelete) return fail(`${meta.label}不能删除`)
        // 新增项「删除」就是直接删掉覆盖项
        if (!builtin) {
          await repo.deleteConfig(kind, id)
          await app.audit(req, { action: 'config.delete', target: `${kind}:${id}`, detail: { kind, id, name: nameOf(kind, id, prev?.data), before: prev?.data ?? null } })
          await broadcast()
          return { ok: true, removed: true }
        }
        const saved = await repo.putConfig({ kind, id, data: prev?.data ?? {}, deleted: true, updatedBy: req.currentUser.name })
        await app.audit(req, { action: 'config.delete', target: `${kind}:${id}`, detail: { kind, id, name: nameOf(kind, id, prev?.data) } })
        await broadcast()
        return saved
      }

      const data = req.body.data ?? {}
      if (kind === 'card' && builtin && data.key !== undefined) return fail('内置指标卡的指标字段不能修改')
      if (kind === 'card' && !builtin && data.key === 'alarms') return fail('告警卡是内置卡，不能重复添加')
      const bad = validateItem(kind, data, { isNew: !builtin })
      if (bad) return fail(bad)

      const saved = await repo.putConfig({ kind, id, data, deleted: false, updatedBy: req.currentUser.name })
      await app.audit(req, {
        action: 'config.update',
        target: `${kind}:${id}`,
        detail: { kind, id, name: nameOf(kind, id, data), created: !builtin && !prev, before: prev?.data ?? null, after: data },
      })
      await broadcast()
      return saved
    },
  )

  app.delete('/api/v1/config/:kind/:id', { preHandler: admin, schema: { params } }, async (req, reply) => {
    const { kind, id } = req.params
    const prev = await repo.getConfig(kind, id)
    if (!prev) return reply.code(404).send({ error: 'not_found', message: '该条目没有改动，无需恢复' })
    await repo.deleteConfig(kind, id)
    const builtin = isBuiltin(kind, id)
    await app.audit(req, {
      action: builtin ? 'config.reset' : 'config.delete',
      target: `${kind}:${id}`,
      detail: { kind, id, name: nameOf(kind, id, prev.data), before: prev.data, deleted: prev.deleted },
    })
    await broadcast()
    return { ok: true, restored: builtin }
  })
}
