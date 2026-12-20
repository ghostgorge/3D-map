import { computed, reactive } from 'vue'

import { DEMO_ACCOUNTS, ROLES, canAct, isAdmin } from '@/data/roles.js'
import { DATA_CONFIG } from '@/data-source/index.js'
import { authApi } from '@/data-source/authApi.js'

/**
 * 登录会话（单例）。
 *
 *   session.state
 *     checking  启动时正在向后端确认登录状态
 *     anon      未登录 → 显示登录页
 *     pending   已登录但必须先改口令（首次登录、被管理员重置）→ 登录页切到改口令表单
 *     ready     已登录
 *     guest     后端开了 PUBLIC_READ，未登录只读浏览
 *   session.user     { id, username, name, role, dept, mustChangePassword, ... }
 *   session.config   后端 /auth/config：是否演示模式、演示账号、角色说明、是否允许匿名浏览
 *   session.notice   登录页上方的提示（如「登录已过期」）
 *
 * mock 模式没有后端：登录页列出演示账号直接点选，身份存在 sessionStorage 里（关掉标签页即失效）。
 * 前端的权限判断只用来决定显示什么，服务端才是裁决方。
 */

export const MOCK = DATA_CONFIG.source === 'mock'
const MOCK_KEY = 'city_mock_user'
const MOCK_ADMIN = { username: 'admin', name: '系统管理员', role: 'admin' }

const session = reactive({
  state: 'checking',
  user: null,
  config: null,
  notice: '',
  error: '',
  // 当前打开的弹窗：null | 'password'（配置后台和用户管理在独立页面 /admin）
  dialog: null,
})

const role = computed(() => (session.user ? ROLES[session.user.role] : null))

function mockConfig() {
  return {
    mock: true,
    demo: true,
    demoUsers: [...DEMO_ACCOUNTS, MOCK_ADMIN],
    publicRead: false,
    roles: ROLES,
  }
}

const mockUser = (a) => ({ id: `mock-${a.username}`, dept: null, mustChangePassword: false, ...a })

function setUser(user) {
  session.user = user
  session.state = !user ? 'anon' : user.mustChangePassword ? 'pending' : 'ready'
  session.error = ''
}

/** 启动时调用一次：读配置、确认当前是否已登录 */
async function init() {
  if (MOCK) {
    session.config = mockConfig()
    const saved = sessionStorage.getItem(MOCK_KEY)
    const acc = saved && session.config.demoUsers.find((a) => a.username === saved)
    setUser(acc ? mockUser(acc) : null)
    return
  }
  try {
    session.config = await authApi.config()
  } catch (e) {
    // 后端都连不上：登录页显示原因，用户可以重试
    session.config = null
    session.error = `无法连接后端：${e.message}`
    session.state = 'anon'
    return
  }
  try {
    const { user } = await authApi.me()
    setUser(user)
  } catch {
    setUser(null)
  }
}

async function login(username, password) {
  session.error = ''
  session.notice = ''
  if (MOCK) {
    const acc = session.config.demoUsers.find((a) => a.username === username)
    if (!acc) throw new Error('未知账号')
    sessionStorage.setItem(MOCK_KEY, acc.username)
    setUser(mockUser(acc))
    return
  }
  const { user } = await authApi.login(username, password)
  setUser(user)
}

async function logout() {
  if (MOCK) sessionStorage.removeItem(MOCK_KEY)
  else await authApi.logout().catch(() => {})
  session.notice = ''
  session.dialog = null
  setUser(null)
}

async function changePassword(oldPassword, newPassword) {
  if (MOCK) throw new Error('演示模式（无后端）不支持修改口令')
  const { user } = await authApi.changePassword(oldPassword, newPassword)
  setUser(user)
}

/** 数据源或接口报 401：凭证过期、被停用、角色被改 */
function expire(message = '登录已失效，请重新登录') {
  if (session.state === 'guest' || session.state === 'anon') return
  session.notice = message
  session.dialog = null
  setUser(null)
}

/** PUBLIC_READ 模式下不登录直接看 */
function browseAsGuest() {
  session.notice = ''
  session.user = null
  session.state = 'guest'
}

/** 当前用户能否对事件执行动作（只决定按钮显示，服务端还会再校验） */
const can = (event, action) => canAct(session.user, event, action)

if (typeof window !== 'undefined') window.__auth = session

export function useAuth() {
  return {
    session,
    role,
    isAdmin: computed(() => isAdmin(session.user)),
    init,
    login,
    logout,
    changePassword,
    expire,
    browseAsGuest,
    can,
  }
}
