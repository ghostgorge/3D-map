/**
 * HTTP 轮询数据源。
 *
 *   GET {base}/metrics            → { population, vehicles, ... }（可只给部分字段）
 *   GET {base}/events?since={id}  → [{ id, time, lv, text }, ...]（新的在后）
 *
 * 协议细节见 docs/DATA_API.md。请求失败时状态转为 offline，指标保留最后一次的值，
 * 下个周期继续重试；连续失败时轮询间隔指数退避，最长 30 秒。
 */
export function createHttpSource({ baseUrl, interval = 3000, fetchImpl = globalThis.fetch } = {}) {
  if (!baseUrl) throw new Error('HTTP 数据源需要 baseUrl（VITE_DATA_URL）')
  const base = baseUrl.replace(/\/+$/, '')

  return {
    kind: 'http',
    connect({ onMetrics, onEvent, onStatus }) {
      let stopped = false
      let timer = null
      let lastId = null
      let failures = 0
      const ctrl = new AbortController()

      const getJson = async (path) => {
        const res = await fetchImpl(base + path, {
          signal: ctrl.signal,
          headers: { Accept: 'application/json' },
        })
        if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`)
        return res.json()
      }

      async function poll() {
        try {
          const q = lastId != null ? `?since=${encodeURIComponent(lastId)}` : ''
          const [metrics, events] = await Promise.all([getJson('/metrics'), getJson('/events' + q)])
          if (stopped) return
          onMetrics(metrics)
          if (Array.isArray(events)) {
            for (const e of events) {
              onEvent(e)
              if (e?.id != null) lastId = e.id
            }
          }
          failures = 0
          onStatus({ state: 'live', at: Date.now() })
        } catch (err) {
          if (stopped) return
          failures++
          onStatus({ state: 'offline', error: String(err?.message ?? err) })
        }
        if (stopped) return
        const wait = failures ? Math.min(30000, interval * 2 ** (failures - 1)) : interval
        timer = setTimeout(poll, wait)
      }

      onStatus({ state: 'connecting' })
      poll()

      return () => {
        stopped = true
        clearTimeout(timer)
        ctrl.abort()
      }
    },
  }
}
