import { beforeEach, describe, expect, it } from 'vitest'
import { useCityStore } from '@/composables/useCityStore.js'
import { DISTRICTS, LANDMARKS, LAYERS } from '@/data/city.js'

const store = useCityStore()
const { state } = store
const d = DISTRICTS[0]
const lm = LANDMARKS[0]

beforeEach(() => store.backToCity())

describe('层级导航', () => {
  it('初始为 L1 全域，自动巡航开启', () => {
    expect(state.level).toBe('city')
    expect(state.autoRotate).toBe(true)
    expect(store.breadcrumb.value).toHaveLength(1)
  })

  it('L1 → L2 片区 → L3 单体 → 逐级返回', () => {
    store.enterDistrict(d.id)
    expect(state.level).toBe('district')
    expect(state.activeDistrict).toBe(d.id)
    expect(state.autoRotate).toBe(false)
    expect(store.cameraGoal.value).toEqual(d.focus)

    store.selectEntity({ kind: 'building', id: 'b1', name: '测试楼', pos: [1, 2], height: 3 })
    expect(state.level).toBe('entity')
    expect(store.breadcrumb.value.map((c) => c.label)).toEqual([
      '东昌府区 · 全域',
      d.name,
      '测试楼',
    ])
    expect(store.cameraGoal.value.target).toEqual([1, 9, 2])

    store.back()
    expect(state.level).toBe('district')
    expect(state.selected).toEqual({ kind: 'district', id: d.id })

    store.back()
    expect(state.level).toBe('city')
    expect(state.activeDistrict).toBe(null)
    expect(state.autoRotate).toBe(true)
  })

  it('从 L1 直接选中地标再返回，回到全域', () => {
    store.selectEntity({ kind: 'landmark', id: lm.id, name: lm.name, pos: lm.pos })
    expect(state.level).toBe('entity')
    store.back()
    expect(state.level).toBe('city')
  })

  it('选中带片区的对象会同步激活片区', () => {
    store.selectEntity({ kind: 'building', id: 'x', district: d.id, pos: [0, 0] })
    expect(state.activeDistrict).toBe(d.id)
  })

  it('未知片区 id 被忽略', () => {
    store.enterDistrict('__nope__')
    expect(state.level).toBe('city')
  })

  it('GIS 全域视角会强制打开 GIS 图层', () => {
    state.layers.gis = false
    store.viewWholeDistrict()
    expect(state.level).toBe('gis')
    expect(state.layers.gis).toBe(true)
  })
})

describe('图层开关', () => {
  it('普通图层可切换', () => {
    const l = LAYERS.find((x) => !x.always)
    const before = state.layers[l.id]
    store.toggleLayer(l.id)
    expect(state.layers[l.id]).toBe(!before)
    store.toggleLayer(l.id)
    expect(state.layers[l.id]).toBe(before)
  })

  it('always 图层不可关闭', () => {
    const l = LAYERS.find((x) => x.always)
    store.toggleLayer(l.id)
    expect(state.layers[l.id]).toBe(true)
  })
})

describe('片区压暗', () => {
  it('L1 全部不压暗；L2 只保留当前片区', () => {
    expect(store.districtDim(d.id)).toBe(1)
    store.enterDistrict(d.id)
    expect(store.districtDim(d.id)).toBe(1)
    expect(store.districtDim(DISTRICTS[1].id)).toBeLessThan(1)
  })
})

describe('数据接入', () => {
  it('数据源推送经校验后写入 store；事件新的在前、最多 6 条', () => {
    let h
    store.startFeed({ kind: 'test', connect: (handlers) => ((h = handlers), () => {}) })
    expect(state.feed.source).toBe('test')

    h.onStatus({ state: 'live', at: 123 })
    h.onMetrics({ aqi: 88, vehicles: 'bad', unknown: 1 })
    for (let i = 0; i < 8; i++) h.onEvent({ id: i, text: `e${i}` })
    h.onEvent({ lv: 'bad' }) // 无文本，丢弃

    expect(state.feed.state).toBe('live')
    expect(state.live.aqi).toBe(88)
    expect(typeof state.live.vehicles).toBe('number')
    expect(state.live).not.toHaveProperty('unknown')
    expect(state.events.map((e) => e.text)).toEqual(['e7', 'e6', 'e5', 'e4', 'e3', 'e2'])
    store.stopFeed()
  })
})
