/**
 * 写入服务：所有写操作（ingest 接口、工单流转、模拟器）都走这里，
 * 保证「写库 → 重算告警统计 → 广播」这条链路只有一份实现。
 */
import { applyAction, recordSync, WorkflowError } from '../../src/data/workflow.js'
import { denyReason } from '../../src/data/roles.js'

/** 由服务端维护的处置字段：外部整条替换（PUT）时没带，就沿用库里的值 */
const WORKFLOW_FIELDS = ['history', 'dept', 'deadline', 'closedAt', 'manual']

export function createService({ repo, hub, snapshotEvents }) {
  let lastStats = null

  /** 重算 alarms / overdue / disposalRate；有变化才广播 */
  async function refreshStats() {
    const stats = await repo.alarmStats()
    const key = JSON.stringify(stats)
    if (key !== lastStats) {
      lastStats = key
      await repo.patchMetrics(stats)
      hub.broadcast({ type: 'metrics', data: stats })
    }
    return stats
  }

  /** 事件写入前：补回服务端字段，状态被外部改动时在时间线上补一条 sync */
  async function prepareEvents(items) {
    const out = []
    for (const item of items) {
      const prev = await repo.get('events', item.id)
      if (!prev) {
        out.push(item)
        continue
      }
      const next = { ...item }
      for (const k of WORKFLOW_FIELDS) if (next[k] === undefined && prev[k] !== undefined) next[k] = prev[k]
      if (next.status === 'open') next.status = prev.status === 'closed' ? 'reported' : prev.status
      out.push(recordSync(prev, next))
    }
    return out
  }

  return {
    refreshStats,

    async snapshot() {
      const [metrics, energy, env, cameras, od, recent, active, config] = await Promise.all([
        repo.getMetrics(),
        repo.list('energy'),
        repo.list('env'),
        repo.list('cameras'),
        repo.list('od'),
        repo.list('events', { limit: snapshotEvents }),
        // 未办结的告警无论多早都要带上，工单面板靠它
        repo.list('events', { active: true }),
        // 站点配置覆盖项（阶段 4）：大屏首屏就按配置渲染
        repo.listConfig(),
      ])
      const byId = new Map([...active, ...recent].map((e) => [e.id, e]))
      const events = [...byId.values()].sort((a, b) => a.time.localeCompare(b.time))
      return { metrics, energy, env, cameras, od, events, config: { items: config } }
    },

    async patchMetrics(patch) {
      // 告警统计由事件推导，不接受外部直接写入，否则会和事件表对不上
      const { alarms: _a, overdue: _o, disposalRate: _d, ...rest } = patch
      if (!Object.keys(rest).length) return repo.getMetrics()
      const metrics = await repo.patchMetrics(rest)
      hub.broadcast({ type: 'metrics', data: rest })
      return metrics
    },

    async upsert(collection, items, { trusted = false } = {}) {
      if (!items.length) return []
      // trusted：模拟器和工单流转产生的记录已经是完整的，不需要再补字段
      const input = collection === 'events' && !trusted ? await prepareEvents(items) : items
      const saved = await repo.upsert(collection, input)
      hub.broadcast({ type: 'upsert', collection, items: saved })
      if (collection === 'events') await refreshStats()
      return saved
    },

    /**
     * 部分更新：只改传入的字段，其余保留。适合设备只上报状态（如 { id, online }）。
     * 不存在的 id 不会被创建，原样列在 missing 里返回。
     */
    async merge(collection, partials) {
      const merged = []
      const missing = []
      for (const p of partials) {
        const cur = await repo.get(collection, p.id)
        if (!cur) missing.push(p.id)
        else {
          const next = { ...cur, ...p }
          // 只改了一种坐标时，丢掉另一种旧坐标，让 normalize 重新换算
          if (p.lnglat && !p.pos) delete next.pos
          if (p.pos && !p.lnglat) delete next.lnglat
          merged.push(next)
        }
      }
      const items = await this.upsert(collection, merged)
      return { items, missing }
    },

    /**
     * 工单流转。
     *   actor：{ id, name, role }。role 为 system 时是持 INGEST_TOKEN 的后台系统，不做角色校验
     * 无权限抛 WorkflowError('forbidden')，非法流转抛 bad_transition 等（路由层转成 403 / 409 / 400）。
     * 人工操作过的告警打上 manual 标记，模拟器不再推进它。
     */
    async act(id, action, params, actor) {
      const cur = await repo.get('events', id)
      if (!cur) throw new WorkflowError('not_found', `事件不存在：${id}`)
      if (actor.role !== 'system') {
        const reason = denyReason(actor, cur, action)
        if (reason) throw new WorkflowError('forbidden', reason)
      }
      const next = {
        ...applyAction(cur, action, { ...params, actor: actor.name, actorId: actor.id, role: actor.role }),
        manual: true,
      }
      const [saved] = await this.upsert('events', [next], { trusted: true })
      return saved
    },

    async remove(collection, ids) {
      const removed = await repo.remove(collection, ids)
      if (removed.length) {
        hub.broadcast({ type: 'remove', collection, ids: removed })
        if (collection === 'events') await refreshStats()
      }
      return removed
    },
  }
}
