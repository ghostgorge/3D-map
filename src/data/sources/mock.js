/**
 * 模拟数据源（默认）：指标随机游走 + 事件模板轮播。
 * 原先分散在 useCityStore 和 RightPanel 里，现在统一走数据源接口，
 * 换成真实后端时界面代码不用改。
 */

export const INITIAL_METRICS = {
  population: 128.4,
  vehicles: 21860,
  congestion: 1.42,
  aqi: 56,
  alarms: 7,
  online: 98.6,
  energy: 4.72,
  visitors: 3.81,
}

export const EVENT_TEMPLATES = [
  { lv: '', text: '东昌路与柳园路交叉口信号配时已自动优化' },
  { lv: 'warn', text: '古城楼东大街人流密度达到黄色预警阈值' },
  { lv: '', text: '光岳楼结构健康监测数据回传正常' },
  { lv: 'bad', text: '兴华路 K3+200 监控点位离线，已派单核查' },
  { lv: '', text: '东昌湖水质在线监测：溶解氧 7.8mg/L，达标' },
  { lv: 'warn', text: '南部产业区 PM2.5 小时均值升至 62μg/m³' },
  { lv: '', text: '万达广场地下车库空余车位 428 个' },
  { lv: '', text: '聊城西站进站客流平稳，安检通道全开' },
  { lv: 'warn', text: '东昌 220kV 变电站负荷率 82%，进入重载' },
  { lv: '', text: '运河商务区 5G 基站扩容完成，接入 12 个小区' },
  { lv: '', text: '市人民医院急救车 3 台在途，平均响应 7.4 分钟' },
  { lv: 'bad', text: '二环东路发生轻微追尾，交警 6 分钟到场' },
  { lv: '', text: '山陕会馆消防物联感知设备自检通过' },
  { lv: '', text: '聊城大学片区供热管网压力正常' },
]

/** 一步随机游走（纯函数，便于测试） */
export function stepMetrics(l, rand = Math.random) {
  const r = () => rand() - 0.5
  return {
    vehicles: Math.round(Math.max(8000, l.vehicles + r() * 420)),
    congestion: +Math.max(1, Math.min(3.2, l.congestion + r() * 0.09)).toFixed(2),
    aqi: Math.round(Math.max(20, Math.min(140, l.aqi + r() * 4))),
    alarms: Math.max(0, Math.round(l.alarms + r() * 1.2)),
    online: +Math.max(93, Math.min(99.9, l.online + r() * 0.25)).toFixed(1),
    energy: +Math.max(2, l.energy + r() * 0.12).toFixed(2),
    visitors: +Math.max(0.5, l.visitors + r() * 0.08).toFixed(2),
    population: +(l.population + r() * 0.03).toFixed(2),
  }
}

export function createMockSource({
  metricsInterval = 1600,
  eventInterval = 4200,
  initialEvents = 5,
  rand = Math.random,
} = {}) {
  return {
    kind: 'mock',
    connect({ onMetrics, onEvent, onStatus }) {
      let cur = { ...INITIAL_METRICS }
      let fi = 0
      const nextEvent = () => onEvent(EVENT_TEMPLATES[fi++ % EVENT_TEMPLATES.length])

      onStatus({ state: 'mock' })
      onMetrics(cur)
      for (let i = 0; i < initialEvents; i++) nextEvent()

      const t1 = setInterval(() => {
        cur = stepMetrics(cur, rand)
        onMetrics(cur)
      }, metricsInterval)
      const t2 = setInterval(nextEvent, eventInterval)

      return () => {
        clearInterval(t1)
        clearInterval(t2)
      }
    },
  }
}
