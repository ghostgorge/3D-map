/**
 * WebSocket 推送数据源。
 *
 * 服务端消息（JSON 文本帧）：
 *   { "type": "metrics", "data": { population, vehicles, ... } }
 *   { "type": "event",   "data": { id, time, lv, text } }
 *
 * 断线自动重连，指数退避 1s → 2s → 4s … 最长 30s；连上后清零。
 * 协议细节见 docs/DATA_API.md。
 */
export function createWsSource({ url, WebSocketImpl = globalThis.WebSocket } = {}) {
  if (!url) throw new Error('WebSocket 数据源需要 url（VITE_DATA_WS）')

  return {
    kind: 'ws',
    connect({ onMetrics, onEvent, onStatus }) {
      let ws = null
      let stopped = false
      let retry = 0
      let timer = null

      function open() {
        onStatus({ state: 'connecting' })
        ws = new WebSocketImpl(url)
        ws.onopen = () => {
          retry = 0
          onStatus({ state: 'live', at: Date.now() })
        }
        ws.onmessage = (msg) => {
          let m
          try {
            m = JSON.parse(msg.data)
          } catch {
            return // 非 JSON 帧直接忽略
          }
          if (m?.type === 'metrics') onMetrics(m.data)
          else if (m?.type === 'event') onEvent(m.data)
          else return
          onStatus({ state: 'live', at: Date.now() })
        }
        ws.onclose = () => {
          if (stopped) return
          const wait = Math.min(30000, 1000 * 2 ** retry++)
          onStatus({ state: 'offline', retryIn: wait })
          timer = setTimeout(open, wait)
        }
        // onerror 之后必然 onclose，重连统一在 onclose 里处理
        ws.onerror = () => {}
      }

      open()

      return () => {
        stopped = true
        clearTimeout(timer)
        ws?.close()
      }
    },
  }
}
