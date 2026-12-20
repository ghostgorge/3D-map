/**
 * DataSource 工厂
 *
 * 所有业务数据（指标、站点读数、设备状态、事件）都经由一个 DataSource 获取。
 * 三种实现接口相同，通过 VITE_DATA_SOURCE 切换：
 *
 *   mock  浏览器内模拟（默认，不需要后端）
 *   rest  轮询后端 REST 快照
 *   ws    REST 首屏 + WebSocket 实时推送（推荐的生产模式）
 *
 * 接口：
 *   kind: string
 *   load(): Promise<Snapshot>           首屏完整快照，失败时抛错
 *   start({ onMessage, onStatus })      开始接收增量（见 src/data/protocol.js 的消息格式）
 *   act(eventId, action, { dept, note }, user): Promise<事件记录>
 *                                       工单流转（见 src/data/workflow.js）；失败时抛错，message 可直接展示。
 *                                       rest / ws 的操作人由服务端按登录 Cookie 认定，user 只给 mock 用
 *   upload(dataUrl): Promise<{ id }>   上传现场照片（阶段 7 移动端巡查）
 *   report(input, user): Promise<事件记录>  巡查上报（见 src/data/patrol.js）
 *   attachmentUrl(id): string           照片地址
 *   onStatus 的 state：live | reconnecting | offline | unauthorized（登录失效，数据源已自行停止）
 *   stop()
 *
 * 对接新的数据来源时，优先让它往后端的 ingest 接口推数据（见 docs/API.md）；
 * 只有在必须由浏览器直连第三方时才新增一种 DataSource。
 */
import { createMockSource } from './mock.js'
import { createRestSource } from './rest.js'
import { createWsSource } from './ws.js'
import { DATA_CONFIG } from './config.js'

// 配置单独成模块：mock.js → configApi.js 也要用它，放在这里会形成循环引用
export { DATA_CONFIG } from './config.js'

export function createDataSource(cfg = DATA_CONFIG) {
  switch (cfg.source) {
    case 'rest':
      return createRestSource({ base: cfg.base, pollMs: cfg.pollMs })
    case 'ws':
      return createWsSource({ base: cfg.base })
    case 'mock':
      return createMockSource()
    default:
      console.warn(`[data] 未知的 VITE_DATA_SOURCE="${cfg.source}"，改用 mock`)
      return createMockSource()
  }
}
