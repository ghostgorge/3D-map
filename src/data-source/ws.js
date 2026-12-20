/**
 * ws 数据源：首屏走 REST 快照，之后由 WebSocket 推送增量。
 * 每次（重）连上，服务端都会先推一份完整快照，所以断线期间丢的消息不需要补。
 *
 * 登录失效：服务端以关闭码 4001 断开（凭证到期、被停用、改了角色）时上报 unauthorized 并停止重连。
 * 握手被拒（401）时浏览器只给 1006，看不出原因，所以「还没连上就断了」时用快照接口探一下。
 */
import { apiUrl, getJson, isUnauthorized, remoteAct, remotePatrol } from './http.js'

export const CLOSE_UNAUTHORIZED = 4001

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
        let opened = false
        ws = new WebSocket(wsUrl())
        ws.onopen = () => {
          opened = true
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
        ws.onclose = async (ev) => {
          ws = null
          if (stopped) return
          if (ev.code === CLOSE_UNAUTHORIZED) return unauthorized()
          if (!opened) {
            try {
              await getJson(apiUrl(base, '/snapshot'))
            } catch (e) {
              if (isUnauthorized(e)) return unauthorized()
            }
            if (stopped) return
          }
          onStatus?.({ state: 'reconnecting', error: `连接断开，${Math.round(backoff / 1000)}s 后重连` })
          retry = setTimeout(connect, backoff)
          backoff = Math.min(maxBackoff, backoff * 2)
        }
        const unauthorized = () => {
          stopped = true
          onStatus?.({ state: 'unauthorized', error: '登录已失效' })
        }
        // onerror 之后一定会触发 onclose，统一在那里处理
        ws.onerror = () => {}
      }
      connect()
    },

    act: remoteAct(base),

    ...remotePatrol(base),

    stop() {
      stopped = true
      clearTimeout(retry)
      ws?.close()
    },
  }
}
