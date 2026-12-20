/** 数据源共用的 HTTP 工具 */

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export async function getJson(url, { timeoutMs = 4000 } = {}) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json' } })
    if (!res.ok) throw new HttpError(res.status, `${url} → HTTP ${res.status}`)
    return await res.json()
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${url} 超时（${timeoutMs}ms）`)
    throw e
  } finally {
    clearTimeout(t)
  }
}

/** 拼接 API 地址。base 为空时走同源（开发期由 Vite 代理到后端） */
export function apiUrl(base, path) {
  return `${(base || '').replace(/\/$/, '')}/api/v1${path}`
}

export async function postJson(url, body, { timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    // 服务端的业务错误（如非法流转）带 message，直接给界面显示
    if (!res.ok) throw new HttpError(res.status, data.message || `${url} → HTTP ${res.status}`)
    return data
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${url} 超时（${timeoutMs}ms）`)
    throw e
  } finally {
    clearTimeout(t)
  }
}

/** rest / ws 共用：工单流转交给服务端裁决 */
export function remoteAct(base) {
  return (id, action, params) =>
    postJson(apiUrl(base, `/events/${encodeURIComponent(id)}/actions`), { action, ...params })
}
