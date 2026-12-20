/**
 * rest 数据源：定时拉取 /api/v1/snapshot，在本地比对出增量后再下发。
 * 适合只能提供 HTTP 接口、无法长连接的对接方（或网关不放行 WebSocket 的内网）。
 */
import { applyMessage, diffSnapshots, emptySnapshot } from '@/data/protocol.js'
import { apiUrl, getJson, remoteAct } from './http.js'

export function createRestSource({ base = '', pollMs = 5000 } = {}) {
  let mirror = emptySnapshot()
  let timer = null
  let stopped = true
  let loaded = false

  const fetchSnapshot = () => getJson(apiUrl(base, '/snapshot'))

  return {
    kind: 'rest',

    async load() {
      const snap = await fetchSnapshot()
      mirror = emptySnapshot()
      applyMessage(mirror, { type: 'snapshot', data: snap })
      loaded = true
      return snap
    },

    start({ onMessage, onStatus }) {
      stopped = false
      const poll = async () => {
        try {
          const next = await fetchSnapshot()
          if (!loaded) {
            // 首屏失败、现在才连上：整体替换掉本地兜底数据
            loaded = true
            applyMessage(mirror, { type: 'snapshot', data: next })
            onMessage({ type: 'snapshot', data: next })
          } else {
            for (const m of diffSnapshots(mirror, next)) {
              applyMessage(mirror, m)
              onMessage(m)
            }
          }
          onStatus?.({ state: 'live', error: null })
        } catch (e) {
          onStatus?.({ state: 'offline', error: e.message })
        }
        if (!stopped) timer = setTimeout(poll, pollMs)
      }
      timer = setTimeout(poll, pollMs)
    },

    act: remoteAct(base),

    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
