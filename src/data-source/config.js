/** 数据源配置（来自 .env，见 .env.example） */
const env = import.meta.env

export const DATA_CONFIG = {
  source: (env.VITE_DATA_SOURCE || 'mock').toLowerCase(),
  base: env.VITE_API_BASE || '',
  pollMs: Number(env.VITE_POLL_MS) || 5000,
  // 后端连不上时：seed = 用内置种子数据先画出来并标记离线；none = 保持空白
  fallback: (env.VITE_DATA_FALLBACK || 'seed').toLowerCase(),
}
