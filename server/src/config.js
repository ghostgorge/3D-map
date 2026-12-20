/** 所有配置都来自环境变量，见 server/.env.example */
const env = process.env

export const config = {
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT) || 3100,
  // 不设 DATABASE_URL 时用内存仓库：零依赖即可启动，重启后数据回到种子状态
  databaseUrl: env.DATABASE_URL || '',
  // 写接口（ingest）的令牌。不设置时写接口一律拒绝，避免裸奔上线
  ingestToken: env.INGEST_TOKEN || '',
  // 1 = 服务端模拟数据流（演示用），0 = 只接收外部推送
  simulate: env.SIMULATE === '1',
  simulateMs: Number(env.SIMULATE_MS) || 1600,
  // 允许跨域访问的前端地址，逗号分隔；默认不开（前端经同源反向代理访问）
  corsOrigin: env.CORS_ORIGIN || '',
  // 快照里带多少条最近事件
  snapshotEvents: Number(env.SNAPSHOT_EVENTS) || 50,
  logLevel: env.LOG_LEVEL || 'info',
}
