/**
 * AI 城市助手（阶段 5）：Claude API tool use 的服务端转发。
 *
 *   GET  /api/v1/assistant/status   助手是否可用、在线（Claude）还是离线（关键词）模式
 *   POST /api/v1/assistant/chat     { message, conversationId?, view? } → { conversationId, reply, actions, tools, mode }
 *   DELETE /api/v1/assistant/conversations/:id   清空一段对话
 *
 * 为什么放在后端：
 *   - API Key 只在服务端环境变量里（ANTHROPIC_API_KEY），浏览器拿不到
 *   - 查告警、取简报数据直接读仓库，不用把整份事件表发给前端再转给模型
 *   - 每次调用记审计、按用户限流，费用可控
 *
 * 工具循环全部在服务端跑完：fly_to / set_layers 在这里校验目标、生成「动作」，随回复一起返回，
 * 由前端执行（镜头、图层开关在浏览器里）；query_alarms / generate_brief 直接对着仓库数据执行。
 * 一句话对应一个 HTTP 请求，前端不需要参与中间轮次。
 *
 * 对话历史存在服务端内存里（按 conversationId），只追加不改写 —— 模型的思考块与工具调用
 * 原样回传，不在中途删改历史。服务重启后对话清空，前端会自动开新对话。
 *
 * 没有配置 API Key 时进入离线模式：用 src/data/assistant.js 的关键词解析处理几类常用指令。
 */
import { randomUUID } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'

import { ASSISTANT_TOOLS, assistantSuggestions, buildSystemPrompt, describeView, executeTool, planOffline } from '../../src/data/assistant.js'
import { indexOverrides, mergeKind } from '../../src/data/siteConfig.js'
import { defaultsFor } from '../../src/data/siteDefaults.js'

const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
const MAX_TOOL_ROUNDS = 6 // 一句话最多几轮工具调用，防止模型反复重试把费用跑飞
const MAX_TURNS = 20 // 一段对话最多几句，超过让前端开新对话（历史越长每次请求越贵）
const MAX_CONVERSATIONS = 500
const CONVERSATION_TTL_MS = 30 * 60_000
const EVENTS_FOR_TOOLS = 500

const ID_RE = /^[A-Za-z0-9-]{8,64}$/

export function assistantMode(config) {
  if (!config.assistant) return 'off'
  return config.anthropicApiKey || config.assistantClient ? 'claude' : 'offline'
}

export function setupAssistantRoutes(app, { repo, config, guard }) {
  const mode = assistantMode(config)
  // 测试时注入假客户端；正常情况下 SDK 从 ANTHROPIC_API_KEY 读取 Key
  const client = mode === 'claude' ? (config.assistantClient ?? new Anthropic({ apiKey: config.anthropicApiKey, maxRetries: 2, timeout: 90_000 })) : null

  /** @type {Map<string, { userId: string, messages: any[], turns: number, busy: boolean, at: number }>} */
  const conversations = new Map()
  const rate = new Map() // userId → 最近一分钟的请求时间戳

  function sweep(now) {
    for (const [id, c] of conversations) if (!c.busy && now - c.at > CONVERSATION_TTL_MS) conversations.delete(id)
    while (conversations.size > MAX_CONVERSATIONS) conversations.delete(conversations.keys().next().value)
  }

  function allow(userId, now) {
    const list = (rate.get(userId) ?? []).filter((t) => now - t < 60_000)
    if (list.length >= config.assistantRatePerMin) {
      rate.set(userId, list)
      return false
    }
    list.push(now)
    rate.set(userId, list)
    return true
  }

  async function loadContext() {
    const idx = indexOverrides(await repo.listConfig())
    const view = (k) => mergeKind(k, defaultsFor(k), idx[k])
    return {
      landmarks: view('landmark'),
      districts: view('district'),
      layers: view('layer'),
      cards: view('card'),
      events: await repo.list('events', { limit: EVENTS_FOR_TOOLS }),
      metrics: await repo.getMetrics(),
      now: Date.now(),
    }
  }

  app.get('/api/v1/assistant/status', { preHandler: guard }, async () => ({
    enabled: mode !== 'off',
    mode,
    ...(mode === 'claude' && { model: config.assistantModel }),
    suggestions: assistantSuggestions(),
  }))

  app.delete('/api/v1/assistant/conversations/:id', { preHandler: guard }, async (req) => {
    const c = conversations.get(req.params.id)
    if (c && c.userId === req.currentUser.id && !c.busy) conversations.delete(req.params.id)
    return { ok: true }
  })

  app.post(
    '/api/v1/assistant/chat',
    {
      preHandler: guard,
      schema: {
        body: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', minLength: 1, maxLength: 500 },
            conversationId: { type: 'string', pattern: ID_RE.source },
            // 前端当前画面，只用于理解「这里」之类的指代
            view: {
              type: 'object',
              properties: {
                level: { type: 'string', maxLength: 20 },
                district: { type: ['string', 'null'], maxLength: 40 },
                selected: { type: ['string', 'null'], maxLength: 120 },
                layers: { type: 'array', maxItems: 40, items: { type: 'string', maxLength: 40 } },
              },
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      if (mode === 'off') return reply.code(503).send({ error: 'assistant_disabled', message: '本平台未启用 AI 助手' })
      const user = req.currentUser
      const now = Date.now()
      if (!allow(user.id, now)) {
        return reply.code(429).send({ error: 'rate_limited', message: `提问太频繁，每分钟最多 ${config.assistantRatePerMin} 次` })
      }
      sweep(now)

      const { message, view } = req.body
      const ctx = await loadContext()

      if (mode === 'offline') {
        const out = planOffline(message, ctx)
        await app.audit(req, { action: 'assistant.chat', detail: { mode, tools: out.tools, question: message.slice(0, 80) } })
        return { conversationId: req.body.conversationId ?? randomUUID(), mode, reply: out.reply, actions: out.actions, tools: out.tools.map((name) => ({ name, ok: true })) }
      }

      // 对话：不存在（过期 / 服务重启）就新开；别人的对话 id 当作不存在
      let id = req.body.conversationId
      let conv = id && conversations.get(id)
      if (!conv || conv.userId !== user.id) {
        id = randomUUID()
        conv = { userId: user.id, messages: [], turns: 0, busy: false, at: now }
        conversations.set(id, conv)
      }
      if (conv.busy) return reply.code(409).send({ error: 'busy', message: '上一句还在处理中' })
      if (conv.turns >= MAX_TURNS) {
        return reply.code(409).send({ error: 'conversation_full', message: '这段对话已经很长了，请开始新对话' })
      }

      const context = describeView(view, ctx)
      const userMsg = { role: 'user', content: [...(context ? [{ type: 'text', text: context }] : []), { type: 'text', text: message }] }
      // 在副本上跑工具循环，成功后再写回：中途出错时不会留下「有 tool_use 没有 tool_result」的半截历史
      const messages = [...conv.messages, userMsg]
      const actions = []
      const tools = []
      const usage = { input: 0, output: 0, cacheRead: 0 }
      let text = ''
      let stop = null
      let servedBy = null

      conv.busy = true
      try {
        const system = buildSystemPrompt(ctx)
        for (let round = 0; ; round++) {
          if (round >= MAX_TOOL_ROUNDS) {
            stop = 'tool_rounds'
            break
          }
          const res = await client.beta.messages.create({
            model: config.assistantModel,
            max_tokens: 16000,
            system,
            tools: ASSISTANT_TOOLS,
            messages,
            output_config: { effort: config.assistantEffort },
            cache_control: { type: 'ephemeral' },
            // 安全分类器拒答时，由 API 自动换模型重试（同一次调用内完成）
            betas: [FALLBACK_BETA],
            fallbacks: 'default',
          })
          usage.input += res.usage?.input_tokens ?? 0
          usage.output += res.usage?.output_tokens ?? 0
          usage.cacheRead += res.usage?.cache_read_input_tokens ?? 0
          if (res.model && res.model !== config.assistantModel) servedBy = res.model
          // 模型输出原样追加（含思考块），下一轮、下一句都按原样回传
          messages.push({ role: 'assistant', content: res.content })

          if (res.stop_reason === 'pause_turn') continue
          if (res.stop_reason !== 'tool_use') {
            text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim()
            stop = res.stop_reason
            break
          }

          // 同一条回复里的多个工具调用，结果放在同一条 user 消息里返回
          const results = []
          for (const call of res.content.filter((b) => b.type === 'tool_use')) {
            const out = executeTool(call.name, call.input, ctx)
            tools.push({ name: call.name, ok: !out.error })
            if (out.action) actions.push(out.action)
            const { action: _a, ...payload } = out
            results.push({
              type: 'tool_result',
              tool_use_id: call.id,
              content: JSON.stringify(out.error ? payload : out.result),
              ...(out.error && { is_error: true }),
            })
          }
          messages.push({ role: 'user', content: results })
        }
      } catch (e) {
        const out = apiError(e)
        app.log.warn({ err: e, status: out.status }, 'AI 助手调用失败')
        // 上游拒绝通常是历史本身有问题，留着只会一直失败：丢掉这段对话，前端下一句自动新开
        if (out.body.error === 'upstream_rejected') conversations.delete(id)
        if (config.assistantFallback !== false && DEGRADABLE.has(out.body.error)) {
          // 内网 / 断网 / 上游故障：降级到离线模式，大屏上「飞到某处、打开图层」这类指令照常可用
          const off = planOffline(message, ctx)
          await app.audit(req, { action: 'assistant.chat', target: id, detail: { mode: 'offline', degraded: out.body.error, tools: off.tools, question: message.slice(0, 80) } })
          return {
            conversationId: id,
            mode: 'offline',
            degraded: out.body.error,
            reply: `（${out.body.message}，已切换为离线模式）\n${off.reply}`,
            actions: off.actions,
            tools: off.tools.map((name) => ({ name, ok: true })),
          }
        }
        await app.audit(req, { action: 'assistant.chat', target: id, ok: false, detail: { mode, question: message.slice(0, 80), error: out.body.error } })
        return reply.code(out.status).send(out.body)
      } finally {
        conv.busy = false
      }

      conv.messages = messages
      conv.turns++
      conv.at = Date.now()

      if (stop === 'refusal') text = '这个请求我没法处理，换个说法试试，或者直接在界面上操作。'
      else if (stop === 'tool_rounds') text = text || '操作步骤太多，已完成其中一部分，请把需求拆开再说一次。'
      else if (stop === 'max_tokens') text = `${text}\n（回复过长，已截断）`
      else if (!text) text = actions.length ? '已完成。' : '（没有回复内容）'

      await app.audit(req, {
        action: 'assistant.chat',
        target: id,
        detail: { mode, question: message.slice(0, 80), tools: tools.map((t) => t.name), stop, ...(servedBy && { servedBy }), tokens: usage },
      })
      return { conversationId: id, mode, reply: text, actions, tools, ...(stop && stop !== 'end_turn' && { stop }), turnsLeft: MAX_TURNS - conv.turns }
    },
  )
}

/** SDK 的错误 → 给前端的状态码和提示（不透传上游原文，里面可能有账号信息） */
/** 这些错误降级到离线模式；upstream_auth / upstream_rejected 是配置或数据问题，照常报错 */
const DEGRADABLE = new Set(['upstream_unreachable', 'upstream_busy', 'upstream_error'])

function apiError(e) {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return { status: 502, body: { error: 'upstream_auth', message: '服务端的 Claude API Key 无效或无权限，请联系管理员' } }
  }
  if (e instanceof Anthropic.RateLimitError) {
    return { status: 503, body: { error: 'upstream_busy', message: 'AI 服务当前繁忙，请稍后再试' } }
  }
  if (e instanceof Anthropic.BadRequestError) {
    return { status: 502, body: { error: 'upstream_rejected', message: 'AI 服务拒绝了这次请求，请开始新对话再试' } }
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return { status: 504, body: { error: 'upstream_unreachable', message: '连不上 AI 服务，请检查服务器外网访问' } }
  }
  if (e instanceof Anthropic.APIError) {
    return { status: 502, body: { error: 'upstream_error', message: 'AI 服务暂时不可用，请稍后再试' } }
  }
  throw e
}
