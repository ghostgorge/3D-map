/**
 * AI 城市助手接口（阶段 5，见 docs/API.md 第 9 节）。
 *   rest / ws：走后端 /api/v1/assistant —— Claude API Key 只在服务端，浏览器不接触
 *   mock：没有后端，用 src/data/assistant.js 的离线解析在浏览器里处理（和服务端离线模式同一份代码）
 * 两种实现返回值一致：{ conversationId, mode, reply, actions, tools }
 */
import { DATA_CONFIG } from './config.js'
import { apiUrl, requestJson } from './http.js'
import { planOffline } from '@/data/assistant.js'

const SUGGESTIONS = ['带我去光岳楼', '只看交通流量和事件处置', '现在有哪些超时告警？', '生成一份全域运行简报']
const url = (p) => apiUrl(DATA_CONFIG.base, p)

const server = {
  status: () => requestJson(url('/assistant/status')),
  // 一句话可能触发几轮工具调用，给足时间
  chat: (body) => requestJson(url('/assistant/chat'), { method: 'POST', body, timeoutMs: 120_000 }),
  reset: (id) => requestJson(url(`/assistant/conversations/${encodeURIComponent(id)}`), { method: 'DELETE' }),
}

const mock = {
  status: async () => ({ enabled: true, mode: 'offline', suggestions: SUGGESTIONS }),
  async chat({ message }, ctx) {
    const out = planOffline(message, ctx)
    return { conversationId: 'mock', mode: 'offline', reply: out.reply, actions: out.actions, tools: out.tools.map((name) => ({ name, ok: true })) }
  },
  reset: async () => ({ ok: true }),
}

export const assistantApi = DATA_CONFIG.source === 'mock' ? mock : server
