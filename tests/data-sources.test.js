import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sanitizeEvent, sanitizeMetrics } from '@/data/sources/schema.js'
import { createMockSource, stepMetrics, INITIAL_METRICS } from '@/data/sources/mock.js'
import { createHttpSource } from '@/data/sources/http.js'
import { createWsSource } from '@/data/sources/ws.js'
import { createDataSource } from '@/data/sources/index.js'
import { mulberry32 } from '@/data/city.js'

/** 收集数据源回调 */
function sink() {
  const s = { metrics: [], events: [], status: [] }
  s.handlers = {
    onMetrics: (m) => s.metrics.push(m),
    onEvent: (e) => s.events.push(e),
    onStatus: (x) => s.status.push(x.state),
  }
  return s
}

describe('sanitizeMetrics', () => {
  it('只保留已知字段，丢弃非数值', () => {
    expect(
      sanitizeMetrics({
        aqi: 60,
        foo: 1,
        vehicles: 'abc',
        online: null,
        energy: NaN,
        visitors: Infinity,
      }),
    ).toEqual({ aqi: 60 })
  })
  it('数字字符串可接受；越界值夹到范围内；整数字段取整', () => {
    expect(sanitizeMetrics({ vehicles: '1234.6', online: 140, congestion: 0.2 })).toEqual({
      vehicles: 1235,
      online: 100,
      congestion: 1,
    })
  })
  it('非对象输入返回空对象', () => {
    expect(sanitizeMetrics(null)).toEqual({})
    expect(sanitizeMetrics('x')).toEqual({})
  })
})

describe('sanitizeEvent', () => {
  it('合法事件', () => {
    const e = sanitizeEvent({ id: 7, lv: 'warn', text: ' 测试 ', time: '2026-12-13T08:00:05Z' })
    expect(e).toMatchObject({ id: '7', lv: 'warn', text: '测试' })
    expect(e.time).toMatch(/^\d{2}:\d{2}:\d{2}$/)
  })
  it('无文本 → null；未知级别 → 正常；超长截断', () => {
    expect(sanitizeEvent({ lv: 'bad' })).toBe(null)
    expect(sanitizeEvent(null)).toBe(null)
    expect(sanitizeEvent({ text: 'x', lv: 'critical' }).lv).toBe('')
    expect(sanitizeEvent({ text: 'a'.repeat(500) }).text).toHaveLength(120)
  })
  it('非法时间退回当前时间，缺 id 自动生成且唯一', () => {
    const a = sanitizeEvent({ text: 'a', time: 'not a date' })
    const b = sanitizeEvent({ text: 'b' })
    expect(a.time).toMatch(/^\d{2}:\d{2}:\d{2}$/)
    expect(a.id).not.toBe(b.id)
  })
})

describe('mock 数据源', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('随机游走始终在合法范围内', () => {
    const rand = mulberry32(1)
    let m = { ...INITIAL_METRICS }
    for (let i = 0; i < 5000; i++) {
      m = stepMetrics(m, rand)
      expect(sanitizeMetrics(m)).toEqual(m)
      expect(m.congestion).toBeLessThanOrEqual(3.2)
      expect(m.online).toBeGreaterThanOrEqual(93)
    }
  })

  it('连接后立即推送初始值和首批事件，之后按间隔推送；断开后停止', () => {
    const s = sink()
    const off = createMockSource({ metricsInterval: 100, eventInterval: 300 }).connect(s.handlers)
    expect(s.status).toEqual(['mock'])
    expect(s.metrics).toHaveLength(1)
    expect(s.events).toHaveLength(5)
    vi.advanceTimersByTime(600)
    expect(s.metrics).toHaveLength(7)
    expect(s.events).toHaveLength(7)
    off()
    vi.advanceTimersByTime(5000)
    expect(s.metrics).toHaveLength(7)
  })
})

describe('http 数据源', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const ok = (body) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })

  it('轮询 /metrics 与 /events，用 since 只取新事件', async () => {
    const calls = []
    const fetchImpl = vi.fn((url) => {
      calls.push(url)
      if (url.includes('/metrics')) return ok({ aqi: 70 })
      return ok(
        url.includes('since=')
          ? []
          : [
              { id: 'e1', text: 'a' },
              { id: 'e2', text: 'b' },
            ],
      )
    })
    const s = sink()
    const off = createHttpSource({ baseUrl: '/api/', interval: 1000, fetchImpl }).connect(
      s.handlers,
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(s.metrics).toEqual([{ aqi: 70 }])
    expect(s.events.map((e) => e.id)).toEqual(['e1', 'e2'])
    expect(s.status).toEqual(['connecting', 'live'])

    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toContain('/api/events?since=e2')
    off()
  })

  it('失败时转 offline 并指数退避，恢复后回到正常间隔', async () => {
    let fail = true
    const fetchImpl = vi.fn(() => (fail ? Promise.resolve({ ok: false, status: 503 }) : ok({})))
    const s = sink()
    const off = createHttpSource({ baseUrl: '/api', interval: 1000, fetchImpl }).connect(s.handlers)
    await vi.advanceTimersByTimeAsync(0) // 第 1 次失败 → 等 1s
    await vi.advanceTimersByTimeAsync(1000) // 第 2 次失败 → 等 2s
    await vi.advanceTimersByTimeAsync(1000)
    const before = fetchImpl.mock.calls.length
    await vi.advanceTimersByTimeAsync(999) // 还在 2s 退避里
    expect(fetchImpl.mock.calls.length).toBe(before)
    expect(s.status.at(-1)).toBe('offline')

    fail = false
    await vi.advanceTimersByTimeAsync(1)
    expect(s.status.at(-1)).toBe('live')
    off()
  })

  it('缺少 baseUrl 时报错', () => {
    expect(() => createHttpSource({})).toThrow(/baseUrl/)
  })
})

describe('ws 数据源', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  class FakeWS {
    static all = []
    constructor(url) {
      this.url = url
      FakeWS.all.push(this)
    }
    close() {
      this.closed = true
    }
    send(obj) {
      this.onmessage?.({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) })
    }
  }

  it('分发 metrics / event，忽略坏帧与未知类型', () => {
    FakeWS.all = []
    const s = sink()
    createWsSource({ url: 'ws://x', WebSocketImpl: FakeWS }).connect(s.handlers)
    const ws = FakeWS.all[0]
    ws.onopen()
    ws.send({ type: 'metrics', data: { aqi: 80 } })
    ws.send({ type: 'event', data: { text: 'hi' } })
    ws.send('not json')
    ws.send({ type: 'other', data: {} })
    expect(s.metrics).toEqual([{ aqi: 80 }])
    expect(s.events).toEqual([{ text: 'hi' }])
    expect(s.status[0]).toBe('connecting')
    expect(s.status.at(-1)).toBe('live')
  })

  it('断线后指数退避重连，连上后退避清零；断开后不再重连', () => {
    FakeWS.all = []
    const s = sink()
    const off = createWsSource({ url: 'ws://x', WebSocketImpl: FakeWS }).connect(s.handlers)
    FakeWS.all[0].onclose()
    vi.advanceTimersByTime(999)
    expect(FakeWS.all).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeWS.all).toHaveLength(2)
    FakeWS.all[1].onclose() // 第二次等 2s
    vi.advanceTimersByTime(1999)
    expect(FakeWS.all).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(FakeWS.all).toHaveLength(3)
    FakeWS.all[2].onopen() // 连上 → 清零
    FakeWS.all[2].onclose()
    vi.advanceTimersByTime(1000)
    expect(FakeWS.all).toHaveLength(4)

    off()
    expect(FakeWS.all[3].closed).toBe(true)
    FakeWS.all[3].onclose?.()
    vi.advanceTimersByTime(60000)
    expect(FakeWS.all).toHaveLength(4)
  })
})

describe('createDataSource', () => {
  it('按环境变量选择；配置缺失或未知时退回模拟数据', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(createDataSource({}).kind).toBe('mock')
    expect(createDataSource({ VITE_DATA_SOURCE: 'http', VITE_DATA_URL: '/api' }).kind).toBe('http')
    expect(createDataSource({ VITE_DATA_SOURCE: 'ws', VITE_DATA_WS: 'ws://x' }).kind).toBe('ws')
    expect(createDataSource({ VITE_DATA_SOURCE: 'http' }).kind).toBe('mock')
    expect(createDataSource({ VITE_DATA_SOURCE: 'kafka' }).kind).toBe('mock')
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})
