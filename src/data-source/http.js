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
