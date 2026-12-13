import { createMockSource } from './mock.js'
import { createHttpSource } from './http.js'
import { createWsSource } from './ws.js'

/**
 * 按环境变量选择数据源：
 *   VITE_DATA_SOURCE=mock（默认） | http | ws
 *   VITE_DATA_URL   HTTP 接口根地址，如 /api/city
 *   VITE_DATA_WS    WebSocket 地址，如 wss://example.com/city
 *
 * 配置不完整时退回模拟数据，并在控制台说明原因 ——
 * 顶栏的数据状态徽标会如实显示「模拟数据」，不会冒充实时。
 */
export function createDataSource(env = import.meta.env) {
  const kind = (env.VITE_DATA_SOURCE || 'mock').trim().toLowerCase()
  try {
    if (kind === 'http') return createHttpSource({ baseUrl: env.VITE_DATA_URL?.trim() })
    if (kind === 'ws') return createWsSource({ url: env.VITE_DATA_WS?.trim() })
    if (kind !== 'mock') console.warn(`[data] 未知数据源 "${kind}"，使用模拟数据`)
  } catch (err) {
    console.warn(`[data] ${err.message}，使用模拟数据`)
  }
  return createMockSource()
}
