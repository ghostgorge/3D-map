/**
 * 写入服务：所有写操作（ingest 接口、模拟器）都走这里，
 * 保证「写库 → 重算告警数 → 广播」这条链路只有一份实现。
 */
export function createService({ repo, hub, snapshotEvents }) {
  async function refreshAlarms() {
    const alarms = await repo.countOpenAlarms()
    const metrics = await repo.patchMetrics({ alarms })
    hub.broadcast({ type: 'metrics', data: { alarms } })
    return metrics
  }

  return {
    async snapshot() {
      const [metrics, energy, env, cameras, od, events] = await Promise.all([
        repo.getMetrics(),
        repo.list('energy'),
        repo.list('env'),
        repo.list('cameras'),
        repo.list('od'),
        repo.list('events', { limit: snapshotEvents }),
      ])
      return { metrics, energy, env, cameras, od, events }
    },

    async patchMetrics(patch) {
      // alarms 由事件推导，不接受外部直接写入，否则会和事件表对不上
      const { alarms: _ignored, ...rest } = patch
      const metrics = await repo.patchMetrics(rest)
      hub.broadcast({ type: 'metrics', data: rest })
      return metrics
    },

    async upsert(collection, items) {
      if (!items.length) return []
      const saved = await repo.upsert(collection, items)
      hub.broadcast({ type: 'upsert', collection, items: saved })
      if (collection === 'events') await refreshAlarms()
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

    async remove(collection, ids) {
      const removed = await repo.remove(collection, ids)
      if (removed.length) {
        hub.broadcast({ type: 'remove', collection, ids: removed })
        if (collection === 'events') await refreshAlarms()
      }
      return removed
    },
  }
}
