/**
 * 本地模拟后端：实现 docs/DATA_API.md 里的 HTTP 接口，用于联调与端到端测试。
 *
 *   node scripts/mock-api.mjs [port]        默认 8787
 *
 * 然后在 .env 里：
 *   VITE_DATA_SOURCE=http
 *   VITE_DATA_URL=http://127.0.0.1:8787/api/city
 */
import { createServer } from 'node:http'
import { INITIAL_METRICS, EVENT_TEMPLATES, stepMetrics } from '../src/data/sources/mock.js'

const port = Number(process.argv[2]) || 8787
let metrics = { ...INITIAL_METRICS }
const events = []
let seq = 0

function addEvent() {
  const t = EVENT_TEMPLATES[seq % EVENT_TEMPLATES.length]
  events.push({
    id: String(++seq),
    time: new Date().toISOString(),
    lv: t.lv,
    text: `[API] ${t.text}`,
  })
  if (events.length > 50) events.shift()
}
for (let i = 0; i < 3; i++) addEvent()
setInterval(() => (metrics = stepMetrics(metrics)), 1500).unref()
setInterval(addEvent, 4000).unref()

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const send = (code, body) => {
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }
  if (url.pathname === '/api/city/metrics') return send(200, metrics)
  if (url.pathname === '/api/city/events') {
    const since = url.searchParams.get('since')
    const i = since ? events.findIndex((e) => e.id === since) : -1
    return send(200, since && i >= 0 ? events.slice(i + 1) : events.slice(-6))
  }
  send(404, { error: 'not found' })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`mock API → http://127.0.0.1:${port}/api/city/{metrics,events}`)
})
