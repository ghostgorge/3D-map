/**
 * WebSocket 广播中心。消息格式见 src/data/protocol.js。
 * 每 30s 发一次 ping，收不到 pong 的连接视为死链接并断开，避免僵尸连接堆积。
 * 每个连接记住所属用户，凭证到期或被吊销时断开。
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
    /**
     * user：{ id, exp }（毫秒）。到期时主动断开，客户端重连时会因凭证过期被拒，转到登录页。
     * 匿名连接（PUBLIC_READ=1）不传 user。
     */
    add(ws, user = null) {
      ws.userId = user?.id ?? null
      if (user?.exp) {
        const t = setTimeout(() => ws.close(4001, 'session expired'), Math.max(0, user.exp - Date.now()))
        t.unref()
        ws.on('close', () => clearTimeout(t))
      }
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
    /** 停用、改角色、改口令后断开该用户的全部连接（4001 = 需要重新登录） */
    kickUser(userId) {
      for (const ws of clients) if (ws.userId === userId) ws.close(4001, 'session revoked')
    },
    close() {
      clearInterval(heartbeat)
      for (const ws of clients) ws.terminate()
      clients.clear()
    },
  }
}
