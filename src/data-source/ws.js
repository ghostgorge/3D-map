/**
 * ws 数据源：首屏走 REST 快照，之后由 WebSocket 推送增量。
 * 每次（重）连上，服务端都会先推一份完整快照，所以断线期间丢的消息不需要补。
 */
import { apiUrl, getJson, remoteAct } from './http.js'

export function createWsSource({ base = '', minBackoff = 1000, maxBackoff = 15000 } = {}) {
  let ws = null
  let stopped = true
  let backoff = minBackoff
  let retry = null

  function wsUrl() {
    const http = apiUrl(base, '/stream')
    if (/^https?:/.test(http)) return http.replace(/^http/, 'ws')
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${proto}//${location.host}${http}`
  }

  return {
    kind: 'ws',

    load: () => getJson(apiUrl(base, '/snapshot')),

    start({ onMessage, onStatus }) {
      stopped = false
      const connect = () => {
        ws = new WebSocket(wsUrl())
        ws.onopen = () => {
          backoff = minBackoff
          onStatus?.({ state: 'live', error: null })
        }
        ws.onmessage = (e) => {
          let msg
          try {
            msg = JSON.parse(e.data)
          } catch {
            return
          }
          if (msg.type !== 'hello') onMessage(msg)
        }
        ws.onclose = () => {
          ws = null
          if (stopped) return
          onStatus?.({ state: 'reconnecting', error: `连接断开，${Math.round(backoff / 1000)}s 后重连` })
          retry = setTimeout(connect, backoff)
          backoff = Math.min(maxBackoff, backoff * 2)
        }
        // onerror 之后一定会触发 onclose，统一在那里处理
        ws.onerror = () => {}
      }
      connect()
    },

    act: remoteAct(base),

    stop() {
      stopped = true
      clearTimeout(retry)
      ws?.close()
    },
  }
}
