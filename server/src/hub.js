/**
 * WebSocket 广播中心。消息格式见 src/data/protocol.js。
 * 每 30s 发一次 ping，收不到 pong 的连接视为死链接并断开，避免僵尸连接堆积。
 */
export function createHub(log) {
  const clients = new Set()

  const heartbeat = setInterval(() => {
    for (const ws of clients) {
      if (ws.isAlive === false) {
        ws.terminate()
        clients.delete(ws)
        continue
      }
      ws.isAlive = false
      ws.ping()
    }
  }, 30_000)
  heartbeat.unref()

  return {
    get size() {
      return clients.size
    },
    add(ws) {
      ws.isAlive = true
      ws.on('pong', () => (ws.isAlive = true))
      ws.on('close', () => clients.delete(ws))
      ws.on('error', (e) => log.warn({ err: e }, 'ws error'))
      clients.add(ws)
    },
    send(ws, msg) {
      if (ws.readyState === 1) ws.send(JSON.stringify(msg))
    },
    broadcast(msg) {
      if (!clients.size) return
      const raw = JSON.stringify(msg)
      for (const ws of clients) if (ws.readyState === 1) ws.send(raw)
    },
    close() {
      clearInterval(heartbeat)
      for (const ws of clients) ws.terminate()
      clients.clear()
    },
  }
}
