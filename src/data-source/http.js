/**
 * 数据源与登录共用的 HTTP 工具。
 * 登录凭证是 HttpOnly Cookie，同源请求由浏览器自动带上；跨域部署（VITE_API_BASE 指向别的域名）
 * 时用 credentials: 'include'，后端 CORS_ORIGIN 需列出前端地址。
 */

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** 是否是「需要重新登录」的错误 */
export const isUnauthorized = (e) => e?.status === 401

export async function requestJson(url, { method = 'GET', body, timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method,
      signal: ctrl.signal,
      credentials: 'include',
      headers: { accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    // 服务端的业务错误（如非法流转、权限不足）带 message，直接给界面显示
    if (!res.ok) throw new HttpError(res.status, data.message || `${url} → HTTP ${res.status}`, data.error)
    return data
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${url} 超时（${timeoutMs}ms）`)
    throw e
  } finally {
    clearTimeout(t)
  }
}

export const getJson = (url, { timeoutMs = 4000 } = {}) => requestJson(url, { timeoutMs })
export const postJson = (url, body, opts = {}) => requestJson(url, { ...opts, method: 'POST', body })

/** 拼接 API 地址。base 为空时走同源（开发期由 Vite 代理到后端） */
export function apiUrl(base, path) {
  return `${(base || '').replace(/\/$/, '')}/api/v1${path}`
}

/** rest / ws 共用：工单流转交给服务端裁决（操作人取自登录身份） */
export function remoteAct(base) {
  return (id, action, params) =>
    postJson(apiUrl(base, `/events/${encodeURIComponent(id)}/actions`), { action, ...params })
}

/**
 * rest / ws 共用：移动端巡查（阶段 7，见 server/src/patrolRoutes.js）
 *   upload(dataUrl)   上传一张照片，返回 { id, url, ... }；照片较大，超时放宽到 30 秒
 *   report(input)     巡查上报，返回事件记录
 *   attachmentUrl(id) 照片地址（<img src>，同源时浏览器自动带登录 Cookie）
 */
export function remotePatrol(base) {
  return {
    upload: (dataUrl) => postJson(apiUrl(base, '/attachments'), { data: dataUrl }, { timeoutMs: 30_000 }),
    report: (input) => postJson(apiUrl(base, '/events/report'), input, { timeoutMs: 15_000 }),
    attachmentUrl: (id) => apiUrl(base, `/attachments/${encodeURIComponent(id)}`),
  }
}
