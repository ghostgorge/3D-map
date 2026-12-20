/**
 * 高德 JSAPI 2.0 安全密钥代理（「代理服务器」模式）
 *
 * 浏览器里设置 window._AMapSecurityConfig = { serviceHost: '<本站>/_AMapService' }，
 * JSAPI 的数据请求就会发到这里，由服务端在查询串末尾加上 jscode=<安全密钥> 再转发给高德。
 * 安全密钥只存在于服务端环境变量 AMAP_SECURITY_CODE，不再出现在前端代码里。
 *
 * 路径映射与高德官方文档给出的 nginx 配置一致：
 *   /_AMapService/v4/map/styles  → https://webapi.amap.com/v4/map/styles
 *   /_AMapService/v3/vectormap   → https://fmap01.amap.com/v3/vectormap
 *   /_AMapService/*              → https://restapi.amap.com/*
 * 参考：https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode
 *
 * 代理要求登录：否则任何人都能借本站消耗你的高德配额。
 */
export const DEFAULT_UPSTREAMS = [
  { prefix: 'v4/map/styles', base: 'https://webapi.amap.com/v4/map/styles' },
  { prefix: 'v3/vectormap', base: 'https://fmap01.amap.com/v3/vectormap' },
  { prefix: '', base: 'https://restapi.amap.com' },
]

const PASS_HEADERS = ['content-type', 'cache-control', 'expires', 'last-modified', 'etag']

export async function setupAmapProxy(app, { config, guard, upstreams = config.amapUpstreams ?? DEFAULT_UPSTREAMS }) {
  if (!config.amapSecurityCode) return

  app.get('/_AMapService/*', { preHandler: guard }, async (req, reply) => {
    const path = req.params['*'] ?? ''
    // 路径里不允许出现 .. 或协议，防止被拼成访问其他主机的地址
    if (path.includes('..') || path.includes('://')) return reply.code(400).send({ error: 'bad_path' })
    const up = upstreams.find((u) => path === u.prefix || path.startsWith(u.prefix ? u.prefix + '/' : ''))
    const rest = up.prefix ? path.slice(up.prefix.length) : '/' + path
    const qs = req.raw.url.includes('?') ? req.raw.url.slice(req.raw.url.indexOf('?') + 1) : ''
    // 去掉客户端自带的 jscode，只用服务端的
    const params = new URLSearchParams(qs)
    params.delete('jscode')
    params.append('jscode', config.amapSecurityCode)
    const target = `${up.base}${rest}?${params}`

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10_000)
    try {
      // 不转发 Cookie 等任何客户端头，只带 UA，避免把本站登录凭证泄露给第三方
      const res = await fetch(target, { signal: ctrl.signal, headers: { 'user-agent': req.headers['user-agent'] ?? 'city-platform' } })
      for (const h of PASS_HEADERS) {
        const v = res.headers.get(h)
        if (v) reply.header(h, v)
      }
      reply.code(res.status)
      return Buffer.from(await res.arrayBuffer())
    } catch (e) {
      req.log.warn({ err: e }, '高德代理请求失败')
      return reply.code(502).send({ error: 'amap_upstream', message: '高德服务暂时不可用' })
    } finally {
      clearTimeout(timer)
    }
  })
}
