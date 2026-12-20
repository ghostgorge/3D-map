/**
 * 阶段 5：AI 城市助手。共享模块（工具执行、离线解析）的单元测试 + 接口测试。
 * 在线模式用假的 Claude 客户端按脚本返回，不访问外网、不需要 API Key。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import Anthropic from '@anthropic-ai/sdk'

import { buildApp } from '../src/app.js'
import { createMemoryRepo } from '../src/repo/memory.js'
import { ASSISTANT_TOOLS, buildCatalog, executeTool, planOffline } from '../../src/data/assistant.js'
import { defaultsFor } from '../../src/data/siteDefaults.js'
import { seedSnapshot } from '../../src/data/seed.js'
import { baseConfig, login } from './helpers.js'

function makeCtx() {
  const snap = seedSnapshot()
  return {
    landmarks: defaultsFor('landmark'),
    districts: defaultsFor('district'),
    layers: defaultsFor('layer'),
    cards: defaultsFor('card'),
    events: snap.events,
    metrics: snap.metrics,
    now: Date.now(),
  }
}

describe('助手工具（共享模块）', () => {
  const ctx = makeCtx()

  test('工具定义符合 strict 要求', () => {
    assert.deepEqual(ASSISTANT_TOOLS.map((t) => t.name), ['fly_to', 'set_layers', 'query_alarms', 'generate_brief'])
    for (const t of ASSISTANT_TOOLS) {
      assert.equal(t.strict, true)
      assert.equal(t.input_schema.additionalProperties, false)
      assert.deepEqual(t.input_schema.required, Object.keys(t.input_schema.properties))
    }
  })

  test('fly_to：按 id、按名称；找不到时给候选', () => {
    assert.equal(executeTool('fly_to', { target_type: 'landmark', target_id: 'guangyue' }, ctx).action.id, 'guangyue')
    assert.equal(executeTool('fly_to', { target_type: 'landmark', target_id: '铁塔' }, ctx).action.id, 'tieta')
    assert.equal(executeTool('fly_to', { target_type: 'district', target_id: '南部先进制造区' }, ctx).action.id, 'south')
    assert.equal(executeTool('fly_to', { target_type: 'city', target_id: '' }, ctx).action.target_type, 'city')
    const miss = executeTool('fly_to', { target_type: 'landmark', target_id: '埃菲尔铁塔塔塔' }, ctx)
    assert.ok(miss.error && miss.candidates.length)
    const alarm = ctx.events.find((e) => e.level !== 'info' && e.pos)
    assert.equal(executeTool('fly_to', { target_type: 'alarm', target_id: alarm.id }, ctx).action.id, alarm.id)
    assert.ok(executeTool('fly_to', { target_type: 'alarm', target_id: 'nope' }, ctx).error)
    assert.ok(executeTool('fly_to', { target_type: 'mars', target_id: 'x' }, ctx).error, '参数不合法返回错误而不是抛异常')
  })

  test('set_layers：底座不能关、停用的不能开、exclusive 关掉其余', () => {
    const layers = defaultsFor('layer').map((l) => (l.id === 'population' ? { ...l, hidden: true } : l))
    const c = { ...ctx, layers }
    const r = executeTool('set_layers', { show: ['population', 'traffic'], hide: ['terrain'], exclusive: false }, c)
    assert.deepEqual(r.action.show, ['traffic'])
    assert.deepEqual(r.action.hide, [])
    assert.deepEqual(r.result.ignored.map((x) => x.reason), ['已被管理员停用', '底座图层不能关闭'])
    const only = executeTool('set_layers', { show: ['traffic'], hide: [], exclusive: true }, c)
    assert.ok(!only.action.hide.includes('terrain'))
    assert.ok(!only.action.hide.includes('traffic'))
    assert.ok(!only.action.hide.includes('population'), '停用的图层本来就不显示')
    assert.ok(only.action.hide.includes('buildings'))
    assert.ok(executeTool('set_layers', { show: ['nope'], hide: [], exclusive: false }, c).error)
  })

  test('query_alarms 与 generate_brief 读的是实时数据', () => {
    const r = executeTool('query_alarms', { scope: 'active', level: 'any', district: '', source: 'any', limit: 3 }, ctx).result
    assert.equal(r.total, ctx.metrics.alarms, '和顶栏告警数一致')
    assert.ok(r.items.length <= 3)
    const overdue = executeTool('query_alarms', { scope: 'overdue', level: 'any', district: '', source: 'any', limit: 30 }, ctx).result
    assert.equal(overdue.total, ctx.metrics.overdue)
    assert.ok(overdue.items.every((e) => e.overdue))
    assert.ok(executeTool('query_alarms', { scope: 'active', level: 'any', district: 'mars', source: 'any', limit: 3 }, ctx).error)

    const b = executeTool('generate_brief', { scope: 'city', focus: 'overall' }, ctx)
    assert.equal(b.result.alarms.active, ctx.metrics.alarms)
    assert.ok(b.result.metrics.some((m) => m.name === '空气质量'))
    assert.equal(b.action.type, 'brief')
    const d = executeTool('generate_brief', { scope: 'ancient', focus: 'overall' }, ctx).result
    assert.equal(d.scope, '中华水上古城')
    assert.ok(d.district.metrics.length)
  })

  test('目录随配置变化（改名、新增地标、停用图层）', () => {
    const landmarks = [...ctx.landmarks.map((l) => (l.id === 'guangyue' ? { ...l, name: '光岳楼（改）' } : l)), { id: 'pier', name: '新码头', district: 'lakeside', pos: [1, 1] }]
    const layers = ctx.layers.map((l) => (l.id === 'population' ? { ...l, hidden: true } : l))
    const cat = buildCatalog({ ...ctx, landmarks, layers })
    assert.match(cat, /guangyue：光岳楼（改）/)
    assert.match(cat, /pier：新码头 · 东昌湖滨文旅带/)
    assert.doesNotMatch(cat, /population/)
  })

  test('离线解析', () => {
    const a = (q) => planOffline(q, ctx)
    assert.deepEqual(a('带我去光岳楼').actions, [{ type: 'fly_to', target_type: 'landmark', id: 'guangyue', name: '光岳楼' }])
    assert.equal(a('进入南部先进制造区').actions[0].id, 'south')
    assert.equal(a('回到全域').actions[0].target_type, 'city')
    const only = a('只看交通和事件处置').actions[0]
    assert.deepEqual(only.show, ['traffic', 'incidents'])
    assert.deepEqual(a('关闭人口密度').actions[0], { type: 'set_layers', show: [], hide: ['population'] })
    assert.deepEqual(a('有哪些超时告警').tools, ['query_alarms'])
    assert.match(a('古城有什么紧急告警').reply, /中华水上古城/)
    assert.match(a('生成运行简报').reply, /运行简报/)
    assert.match(a('你好').reply, /离线模式/)
  })
})

/* ------------------------------------------------------------------ *
 * 接口
 * ------------------------------------------------------------------ */

const text = (t) => ({ type: 'text', text: t })
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input })
const msg = (content, stop_reason = 'end_turn') => ({
  id: `msg_${Math.random().toString(36).slice(2)}`,
  model: 'claude-opus-5-5',
  role: 'assistant',
  content,
  stop_reason,
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0 },
})

/** 按脚本回放的假客户端，记录每次请求参数（深拷贝，便于检查当时的历史） */
function fakeClient() {
  const calls = []
  const script = []
  return {
    calls,
    script,
    beta: {
      messages: {
        async create(params) {
          calls.push(structuredClone(params))
          const next = script.shift()
          if (!next) throw new Error('脚本用完了')
          if (next instanceof Error) throw next
          return next
        },
      },
    },
  }
}

describe('助手接口：离线模式', () => {
  let app, operator, admin
  before(async () => {
    const repo = createMemoryRepo()
    await repo.init({ reset: true })
    app = await buildApp({ repo, config: { ...baseConfig, assistant: true, anthropicApiKey: '', assistantRatePerMin: 30 }, logger: false })
    operator = await login(app, 'operator')
    admin = await login(app, 'admin')
  })
  after(() => app.close())

  test('需要登录；状态接口报告离线模式', async () => {
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', payload: { message: 'hi' } })).statusCode, 401)
    const s = (await app.inject({ url: '/api/v1/assistant/status', headers: operator })).json()
    assert.equal(s.mode, 'offline')
    assert.equal((await app.inject({ url: '/api/v1/health' })).json().assistant, 'offline')
  })

  test('离线指令返回动作，并记审计', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', headers: operator, payload: { message: '带我去光岳楼' } })
    assert.equal(r.statusCode, 200)
    const body = r.json()
    assert.equal(body.mode, 'offline')
    assert.equal(body.actions[0].id, 'guangyue')
    const audit = (await app.inject({ url: '/api/v1/audit?action=assistant', headers: admin })).json().items[0]
    assert.equal(audit.action, 'assistant.chat')
    assert.equal(audit.detail.question, '带我去光岳楼')
  })

  test('参数校验', async () => {
    const bad = (payload) => app.inject({ method: 'POST', url: '/api/v1/assistant/chat', headers: operator, payload })
    assert.equal((await bad({ message: '' })).statusCode, 400)
    assert.equal((await bad({ message: 'x'.repeat(501) })).statusCode, 400)
    assert.equal((await bad({ message: 'x', conversationId: '../etc' })).statusCode, 400)
  })
})

describe('助手接口：关闭', () => {
  test('ASSISTANT=0 时返回 503', async () => {
    const repo = createMemoryRepo()
    await repo.init({ reset: true })
    const app = await buildApp({ repo, config: { ...baseConfig, assistant: false }, logger: false })
    const op = await login(app, 'operator')
    assert.equal((await app.inject({ url: '/api/v1/assistant/status', headers: op })).json().enabled, false)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', headers: op, payload: { message: 'x' } })).statusCode, 503)
    await app.close()
  })
})

describe('助手接口：Claude 模式（假客户端）', () => {
  let app, repo, client, operator, leader, admin
  const chat = (payload, who = operator) => app.inject({ method: 'POST', url: '/api/v1/assistant/chat', headers: who, payload })

  before(async () => {
    repo = createMemoryRepo()
    await repo.init({ reset: true })
    client = fakeClient()
    app = await buildApp({
      repo,
      config: { ...baseConfig, assistant: true, assistantClient: client, assistantModel: 'claude-opus-5-5', assistantEffort: 'low', assistantRatePerMin: 100 },
      logger: false,
    })
    operator = await login(app, 'operator')
    leader = await login(app, 'leader')
    admin = await login(app, 'admin')
  })
  after(() => app.close())

  test('工具循环：动作交给前端，结果在一条消息里回给模型，历史只追加', async () => {
    client.calls.length = 0
    const thinking = { type: 'thinking', thinking: '', signature: 'sig-1' }
    const c1 = [thinking, toolUse('tu1', 'fly_to', { target_type: 'district', target_id: 'ancient' }), toolUse('tu2', 'set_layers', { show: ['tourism', 'incidents'], hide: [], exclusive: true })]
    client.script.push(
      msg(structuredClone(c1), 'tool_use'),
      msg([text('已进入中华水上古城，只显示文旅景区和事件处置。')]),
    )
    const r = await chat({ message: '去古城，只看文旅和告警', view: { level: 'city', district: null, selected: null, layers: ['terrain', 'traffic'] } })
    assert.equal(r.statusCode, 200, r.body)
    const body = r.json()
    assert.equal(body.mode, 'claude')
    assert.equal(body.reply, '已进入中华水上古城，只显示文旅景区和事件处置。')
    assert.deepEqual(body.actions.map((a) => a.type), ['fly_to', 'set_layers'])
    assert.deepEqual(body.tools, [{ name: 'fly_to', ok: true }, { name: 'set_layers', ok: true }])

    const [first, second] = client.calls
    assert.equal(first.model, 'claude-opus-5-5')
    assert.deepEqual(first.output_config, { effort: 'low' })
    assert.equal(first.fallbacks, 'default')
    assert.ok(first.betas.includes('server-side-fallback-2026-07-01'))
    assert.equal(first.thinking, undefined, '思考不能关，交给模型自适应')
    assert.ok(first.tools.every((t) => t.strict))
    assert.match(first.system.map((b) => b.text).join('\n'), /guangyue：光岳楼/)
    assert.match(first.messages[0].content[0].text, /页面上下文.*已开图层：地形水系、交通流量/)
    // 第二次请求：上一条 assistant 原样回传（含思考块），两个 tool_result 在同一条 user 消息里
    assert.deepEqual(second.messages[1].content, c1)
    assert.equal(second.messages[2].role, 'user')
    assert.deepEqual(second.messages[2].content.map((b) => b.tool_use_id), ['tu1', 'tu2'])

    // 下一句：沿用对话，之前的历史逐条不变
    client.script.push(msg([text('好的。')]))
    const r2 = await chat({ message: '谢谢', conversationId: body.conversationId })
    assert.equal(r2.json().conversationId, body.conversationId)
    const third = client.calls[2]
    assert.deepEqual(third.messages.slice(0, 4), [...second.messages, { role: 'assistant', content: [text('已进入中华水上古城，只显示文旅景区和事件处置。')] }])
    assert.equal(third.messages.length, 5)
  })

  test('查询类工具读仓库实时数据；找不到目标时 is_error', async () => {
    client.calls.length = 0
    client.script.push(
      msg([toolUse('q1', 'query_alarms', { scope: 'active', level: 'any', district: '', source: 'any', limit: 5 }), toolUse('q2', 'fly_to', { target_type: 'landmark', target_id: '不存在的楼' })], 'tool_use'),
      msg([text('当前有若干告警。')]),
    )
    const body = (await chat({ message: '现在有几起告警' })).json()
    assert.deepEqual(body.tools, [{ name: 'query_alarms', ok: true }, { name: 'fly_to', ok: false }])
    assert.deepEqual(body.actions, [])
    const results = client.calls[1].messages.at(-1).content
    const metrics = await repo.getMetrics()
    assert.equal(JSON.parse(results[0].content).total, metrics.alarms)
    assert.equal(results[1].is_error, true)
    assert.match(JSON.parse(results[1].content).error, /没有找到地标/)
  })

  test('领导（只读角色）也能用；别人的对话 id 不能续', async () => {
    client.script.push(msg([text('A')]))
    const mine = (await chat({ message: '你好' })).json().conversationId
    client.script.push(msg([text('B')]))
    const theirs = (await chat({ message: '你好', conversationId: mine }, leader)).json()
    assert.notEqual(theirs.conversationId, mine)
    assert.equal(client.calls.at(-1).messages.length, 1, '领导开的是新对话，看不到别人的历史')
  })

  test('拒答、上游错误', async () => {
    client.script.push(msg([], 'refusal'))
    assert.match((await chat({ message: 'x' })).json().reply, /没法处理/)

    client.script.push(new Anthropic.AuthenticationError(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers()))
    const r = await chat({ message: '你好' })
    assert.equal(r.statusCode, 502)
    assert.equal(r.json().error, 'upstream_auth')
    assert.doesNotMatch(r.body, /x-api-key/, '不透传上游原文')
    const fail = (await app.inject({ url: '/api/v1/audit?action=assistant&ok=false', headers: admin })).json().items[0]
    assert.equal(fail.detail.error, 'upstream_auth')

    // 连不上 Claude API：降级到离线模式（阶段 7），而不是报错
    client.script.push(new Anthropic.APIConnectionError({ message: 'down' }))
    const d = await chat({ message: '飞到古城' })
    assert.equal(d.statusCode, 200)
    assert.equal(d.json().mode, 'offline')
    assert.equal(d.json().degraded, 'upstream_unreachable')
    assert.match(d.json().reply, /离线模式/)
  })

  test('出错的一句不进历史', async () => {
    client.script.push(msg([text('一')]))
    const id = (await chat({ message: '第一句' })).json().conversationId
    client.script.push(msg([toolUse('t1', 'fly_to', { target_type: 'city', target_id: '' })], 'tool_use'), new Anthropic.APIConnectionError({ message: 'down' }))
    assert.equal((await chat({ message: '第二句', conversationId: id })).json().degraded, 'upstream_unreachable')
    client.script.push(msg([text('三')]))
    await chat({ message: '第三句', conversationId: id })
    const last = client.calls.at(-1).messages
    assert.equal(last.length, 3, '第一句 + 回复 + 第三句，第二句的半截工具调用不在里面')
    assert.equal(last[2].content.at(-1).text, '第三句')
  })

  test('工具轮数上限', async () => {
    for (let i = 0; i < 6; i++) client.script.push(msg([toolUse(`loop${i}`, 'fly_to', { target_type: 'city', target_id: '' })], 'tool_use'))
    const body = (await chat({ message: '一直转' })).json()
    assert.equal(body.stop, 'tool_rounds')
    assert.equal(client.script.length, 0)
  })
})

describe('助手接口：关闭降级', () => {
  test('ASSISTANT_FALLBACK=0 时连不上就报 504', async () => {
    const repo = createMemoryRepo()
    await repo.init({ reset: true })
    const client = fakeClient()
    const app = await buildApp({ repo, config: { ...baseConfig, assistant: true, assistantClient: client, assistantFallback: false, assistantRatePerMin: 100 }, logger: false })
    const op = await login(app, 'operator')
    client.script.push(new Anthropic.APIConnectionError({ message: 'down' }))
    const r = await app.inject({ method: 'POST', url: '/api/v1/assistant/chat', headers: op, payload: { message: '你好' } })
    assert.equal(r.statusCode, 504)
    await app.close()
  })
})

describe('助手接口：限流', () => {
  test('每人每分钟次数', async () => {
    const repo = createMemoryRepo()
    await repo.init({ reset: true })
    const app = await buildApp({ repo, config: { ...baseConfig, assistant: true, assistantRatePerMin: 2 }, logger: false })
    const op = await login(app, 'operator')
    const leader = await login(app, 'leader')
    const send = (h) => app.inject({ method: 'POST', url: '/api/v1/assistant/chat', headers: h, payload: { message: '回到全域' } })
    assert.equal((await send(op)).statusCode, 200)
    assert.equal((await send(op)).statusCode, 200)
    assert.equal((await send(op)).statusCode, 429)
    assert.equal((await send(leader)).statusCode, 200, '按人计')
    await app.close()
  })
})
