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
  // 1 = 工单只允许持 INGEST_TOKEN 的后台系统流转，登录用户只能看（例如工单以 12345 系统为准时）。
  // 0（默认）= 登录用户按角色操作
  actionsRequireToken: env.ACTIONS_REQUIRE_TOKEN === '1',
  // 多久重算一次告警统计（超时数会随时间变化，即使没有新事件），毫秒；0 = 不定时
  statsIntervalMs: env.STATS_INTERVAL_MS === undefined ? 30_000 : Number(env.STATS_INTERVAL_MS),
  // 允许跨域访问的前端地址，逗号分隔；默认不开（前端经同源反向代理访问）
  corsOrigin: env.CORS_ORIGIN || '',
  // 快照里带多少条最近事件
  snapshotEvents: Number(env.SNAPSHOT_EVENTS) || 50,
  logLevel: env.LOG_LEVEL || 'info',

  /* ---------------- 阶段 3：登录与权限 ---------------- */
  // 签发登录凭证的密钥。不设置时每次启动随机生成（重启后所有人要重新登录），正式环境必须设置
  jwtSecret: env.JWT_SECRET || '',
  // 登录有效期（小时），默认一个班次
  sessionHours: Number(env.SESSION_HOURS) || 12,
  // 1 = 读接口（大屏数据、实时推送）不需要登录。只适合内网展示终端
  publicRead: env.PUBLIC_READ === '1',
  // 1 = 自动创建演示账号（口令见 docs/API.md）。正式环境不要开
  demoUsers: env.DEMO_USERS === '1',
  // 首次启动、库里还没有用户时创建的管理员口令；不设置则随机生成并打印到日志
  adminPassword: env.ADMIN_PASSWORD || '',
  // 部署在 nginx 等反向代理之后时设为 1，才能拿到真实客户端 IP 和协议（审计、Secure Cookie 依赖它）
  trustProxy: env.TRUST_PROXY === '1',
  // 登录 Cookie 的 Secure 标记：auto = HTTPS 访问时自动加上；1 = 总是；0 = 从不
  cookieSecure: env.COOKIE_SECURE || 'auto',
  // 审计日志保留天数。《网络安全法》要求网络日志留存不少于六个月
  auditRetainDays: Number(env.AUDIT_RETAIN_DAYS) || 180,

  /* ---------------- 高德安全密钥代理 ---------------- */
  // 填写后，前端不再持有安全密钥，改走 /_AMapService 代理，由服务端附加 jscode
  amapSecurityCode: env.AMAP_SECURITY_CODE || '',

  /* ---------------- 阶段 5：AI 城市助手 ---------------- */
  // 0 = 关闭助手。默认开启：有 ANTHROPIC_API_KEY 时走 Claude，没有时为离线（关键词）模式
  assistant: env.ASSISTANT !== '0',
  // Claude API Key，只在服务端使用，前端拿不到
  anthropicApiKey: env.ANTHROPIC_API_KEY || '',
  assistantModel: env.ASSISTANT_MODEL || 'claude-opus-5-5',
  // 思考深度：low | medium | high。大屏问答以短指令为主，low 响应最快、费用最低
  assistantEffort: env.ASSISTANT_EFFORT || 'low',
  // 每个用户每分钟最多提问几次
  assistantRatePerMin: Number(env.ASSISTANT_RATE_PER_MIN) || 12,
  // 阶段 7：Claude API 连不上 / 繁忙 / 故障时，自动改用离线（关键词）模式回答，并在回复里注明。
  // 0 = 不降级，直接报错。Key 无效、请求被拒不降级（那是配置问题，要让管理员看到）
  assistantFallback: env.ASSISTANT_FALLBACK !== '0',
}
