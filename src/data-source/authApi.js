/**
 * 登录、用户管理、审计接口（见 docs/API.md 第 7 节）。
 * 只在 rest / ws 模式下使用；mock 模式没有后端，由 useAuth 在本地模拟登录。
 */
import { DATA_CONFIG } from './config.js'
import { apiUrl, requestJson } from './http.js'

const url = (p) => apiUrl(DATA_CONFIG.base, p)
const qs = (q) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, v)
  const s = p.toString()
  return s ? `?${s}` : ''
}

export const authApi = {
  config: () => requestJson(url('/auth/config'), { timeoutMs: 4000 }),
  me: () => requestJson(url('/auth/me'), { timeoutMs: 4000 }),
  login: (username, password) => requestJson(url('/auth/login'), { method: 'POST', body: { username, password } }),
  logout: () => requestJson(url('/auth/logout'), { method: 'POST', body: {} }),
  changePassword: (oldPassword, newPassword) =>
    requestJson(url('/auth/password'), { method: 'POST', body: { oldPassword, newPassword } }),

  listUsers: () => requestJson(url('/users')),
  createUser: (body) => requestJson(url('/users'), { method: 'POST', body }),
  updateUser: (id, body) => requestJson(url(`/users/${encodeURIComponent(id)}`), { method: 'PATCH', body }),
  resetPassword: (id) => requestJson(url(`/users/${encodeURIComponent(id)}/reset-password`), { method: 'POST', body: {} }),

  listAudit: (q = {}) => requestJson(url(`/audit${qs(q)}`)),
}
