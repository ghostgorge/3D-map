/**
 * 配置后台的读写接口（阶段 4，见 docs/API.md 第 8 节）。
 *   rest / ws：走后端 /api/v1/config
 *   mock：没有后端，覆盖项存在浏览器 localStorage 里 —— 同一浏览器里另开的大屏标签页会通过
 *         storage 事件实时收到（见 mock.js），方便不接后端时演示配置后台
 * 两种实现返回值一致；校验规则同一份（src/data/siteConfig.js），mock 也按它校验。
 */
import { DATA_CONFIG } from './config.js'
import { apiUrl, requestJson } from './http.js'
import { KINDS, KIND_META, validateItem } from '@/data/siteConfig.js'
import { defaultsFor, isBuiltin } from '@/data/siteDefaults.js'

export const MOCK_CONFIG_KEY = 'city_site_config'

export function readMockConfig() {
  try {
    const items = JSON.parse(localStorage.getItem(MOCK_CONFIG_KEY) || '[]')
    return Array.isArray(items) ? items : []
  } catch {
    return []
  }
}

function writeMockConfig(items) {
  localStorage.setItem(MOCK_CONFIG_KEY, JSON.stringify(items))
  // storage 事件只发给其他标签页，本页的大屏（如果有）手动通知
  window.dispatchEvent(new CustomEvent('city-config', { detail: { items } }))
}

const url = (p) => apiUrl(DATA_CONFIG.base, p)

const server = {
  list: () => requestJson(url('/config')).then((r) => r.items),
  defaults: () => requestJson(url('/config/defaults')),
  put: (kind, id, data) => requestJson(url(`/config/${kind}/${encodeURIComponent(id)}`), { method: 'PUT', body: { data } }),
  hide: (kind, id) => requestJson(url(`/config/${kind}/${encodeURIComponent(id)}`), { method: 'PUT', body: { deleted: true } }),
  reset: (kind, id) => requestJson(url(`/config/${kind}/${encodeURIComponent(id)}`), { method: 'DELETE' }),
}

function mockError(message) {
  return Object.assign(new Error(message), { status: 400 })
}

const mock = {
  async list() {
    return readMockConfig()
  },
  async defaults() {
    return Object.fromEntries(KINDS.map((k) => [k, defaultsFor(k)]))
  },
  async put(kind, id, data) {
    const builtin = isBuiltin(kind, id)
    if (!builtin && !KIND_META[kind].canCreate) throw mockError(`${KIND_META[kind].label}不能新增`)
    const bad = validateItem(kind, data, { isNew: !builtin })
    if (bad) throw mockError(bad)
    const items = readMockConfig().filter((i) => !(i.kind === kind && i.id === id))
    const rec = { kind, id, data, deleted: false, updatedBy: '演示模式', updatedAt: new Date().toISOString() }
    writeMockConfig([...items, rec])
    return rec
  },
  async hide(kind, id) {
    if (!KIND_META[kind].canDelete) throw mockError(`${KIND_META[kind].label}不能删除`)
    const items = readMockConfig().filter((i) => !(i.kind === kind && i.id === id))
    if (isBuiltin(kind, id)) items.push({ kind, id, data: {}, deleted: true, updatedBy: '演示模式', updatedAt: new Date().toISOString() })
    writeMockConfig(items)
    return { ok: true }
  },
  async reset(kind, id) {
    writeMockConfig(readMockConfig().filter((i) => !(i.kind === kind && i.id === id)))
    return { ok: true }
  },
}

export const configApi = DATA_CONFIG.source === 'mock' ? mock : server
