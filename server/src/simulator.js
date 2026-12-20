/**
 * 服务端模拟数据流（SIMULATE=1）。与前端 mock 用同一个模拟器，
 * 但写入走 service，所以数据会落库并通过 WebSocket 推给所有前端 ——
 * 用来演示「多块大屏看到同一份实时数据」，也用来压测推送链路。
 */
import { createSimulator } from '../../src/data/simulate.js'

export function startSimulator({ service, intervalMs, log }) {
  const sim = createSimulator()
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return // 上一拍没写完（比如数据库慢）就跳过，不堆积
    busy = true
    try {
      const snap = await service.snapshot()
      const { metrics, upserts } = sim.tick(snap)
      for (const [col, items] of Object.entries(upserts)) await service.upsert(col, items, { trusted: true })
      await service.patchMetrics(metrics)
    } catch (e) {
      log.error({ err: e }, 'simulator tick failed')
    } finally {
      busy = false
    }
  }, intervalMs)
  return () => clearInterval(timer)
}
