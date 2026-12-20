/**
 * 登录、会话与权限
 *
 * 会话：登录后签发 JWT，放在 HttpOnly + SameSite=Strict 的 Cookie 里。
 *   · HttpOnly：页面脚本读不到，被 XSS 注入也偷不走凭证
 *   · SameSite=Strict：其他网站发起的请求不带 Cookie，防 CSRF；
 *     另外所有写接口只收 application/json，表单无法伪造
 *   · WebSocket 握手同源，会自动带上 Cookie，不需要另外传 token
 *
 * 吊销：JWT 里带 tv（token_version）。改口令、改角色、停用时 tv + 1，
 * 每个请求都会核对库里的值，旧凭证立即失效，该用户的 WebSocket 也会被断开。
 */
import { randomBytes, randomUUID } from 'node:crypto'
import cookie from '@fastify/cookie'
import jwt from '@fastify/jwt'

import { DEPT_MAP } from '../../../src/data/org.js'
import { DEMO_ACCOUNTS, ROLES, ROLE_IDS, needsDept } from '../../../src/data/roles.js'
import { createAudit } from './audit.js'
import { burnTime, checkPolicy, hashPassword, randomPassword, verifyPassword } from './password.js'
import { createThrottle } from './throttle.js'

export const COOKIE = 'city_session'

/** 演示账号，DEMO_USERS=1 时自动创建。口令统一，见 docs/API.md */
export const DEMO_PASSWORD = 'Demo1234'
export const DEMO_USERS = DEMO_ACCOUNTS

/** 对外返回的用户信息：去掉口令哈希和凭证版本 */
export function publicUser(u) {
  if (!u) return null
  const { passwordHash: _h, tokenVersion: _t, ...rest } = u
  return rest
}

const newUserId = () => `u-${randomUUID().slice(0, 8)}`

/** 首次启动建管理员；演示模式补齐演示账号 */
export async function ensureUsers(repo, config, log) {
  if ((await repo.countUsers()) === 0) {
    let password = config.adminPassword || (config.demoUsers ? DEMO_PASSWORD : '')
    const generated = !password
    if (generated) password = randomPassword()
    const bad = checkPolicy(password, 'admin')
    if (bad) throw new Error(`ADMIN_PASSWORD 不符合口令策略：${bad}`)
    await repo.createUser({
      id: newUserId(),
      username: 'admin',
      name: '系统管理员',
      role: 'admin',
      passwordHash: await hashPassword(password),
      // 随机生成的口令只在日志里出现一次，首次登录必须改掉
      mustChangePassword: generated,
    })
    if (generated) log.warn(`首次启动：已创建管理员账号 admin，初始口令 ${password}（首次登录须修改，本条日志之后不再显示）`)
    else log.info('首次启动：已创建管理员账号 admin')
  }
  if (config.demoUsers) {
    for (const d of DEMO_USERS) {
      if (await repo.getUserByUsername(d.username)) continue
      await repo.createUser({ id: newUserId(), ...d, passwordHash: await hashPassword(DEMO_PASSWORD) })
    }
    log.warn(`演示模式：已启用演示账号（口令 ${DEMO_PASSWORD}），正式环境请关闭 DEMO_USERS`)
  }
}

export async function setupAuth(app, { repo, config, hub }) {
  const secret = config.jwtSecret || randomBytes(32).toString('hex')
  if (!config.jwtSecret) app.log.warn('未设置 JWT_SECRET：已随机生成，服务重启后所有用户需要重新登录')

  await app.register(cookie)
  await app.register(jwt, { secret, sign: { expiresIn: `${config.sessionHours}h` } })

  const audit = createAudit(repo, app.log)
  const throttle = createThrottle()
  app.decorate('audit', audit)
  app.addHook('onClose', async () => throttle.close())

  /* ---------------- 会话 ---------------- */

  const secure = (req) => (config.cookieSecure === '1' ? true : config.cookieSecure === '0' ? false : req.protocol === 'https')

  function issueSession(req, reply, user) {
    const token = app.jwt.sign({ sub: user.id, tv: user.tokenVersion, role: user.role })
    reply.setCookie(COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: secure(req),
      maxAge: config.sessionHours * 3600,
    })
  }

  /** 解析当前用户；结果缓存在 req 上。无效凭证不抛错，返回 null */
  async function loadUser(req) {
    if (req.currentUser !== undefined) return req.currentUser
    req.currentUser = null
    const token = req.cookies?.[COOKIE]
    if (!token) return null
    try {
      const payload = app.jwt.verify(token)
      const u = await repo.getUser(payload.sub)
      if (u && !u.disabled && u.tokenVersion === payload.tv) {
        req.currentUser = publicUser(u)
        req.sessionExp = payload.exp * 1000
      }
    } catch {
      // 过期、篡改、密钥更换：一律视为未登录
    }
    return req.currentUser
  }

  /**
   * 要求登录。被要求改口令的用户（首次登录、被管理员重置）只能访问
   * 带 config.allowPendingPassword 的路由（查看自己、改口令、退出）。
   */
  async function requireUser(req, reply) {
    const u = await loadUser(req)
    if (!u) return reply.code(401).send({ error: 'unauthenticated', message: '请先登录' })
    if (u.mustChangePassword && !req.routeOptions.config?.allowPendingPassword) {
      return reply.code(403).send({ error: 'must_change_password', message: '请先修改初始口令' })
    }
  }

  const requireRole =
    (...roles) =>
    async (req, reply) => {
      await requireUser(req, reply)
      if (reply.sent) return reply
      if (!roles.includes(req.currentUser.role)) {
        return reply.code(403).send({ error: 'forbidden', message: `需要「${roles.map((r) => ROLES[r].label).join(' / ')}」角色` })
      }
    }

  /** 读接口：默认要求登录；PUBLIC_READ=1 时匿名可读 */
  const readGuard = config.publicRead
    ? async (req) => {
        await loadUser(req)
      }
    : requireUser

  app.decorate('auth', { loadUser, requireUser, requireRole, readGuard })

  /* ---------------- 登录 / 退出 / 当前用户 / 改口令 ---------------- */

  app.get('/api/v1/auth/config', async () => ({
    demo: config.demoUsers,
    demoUsers: config.demoUsers ? DEMO_USERS.map((d) => ({ ...d, password: DEMO_PASSWORD })) : [],
    publicRead: config.publicRead,
    roles: ROLES,
  }))

  app.post(
    '/api/v1/auth/login',
    {
      schema: {
        body: {
          type: 'object',
          required: ['username', 'password'],
          properties: { username: { type: 'string', minLength: 1, maxLength: 64 }, password: { type: 'string', minLength: 1, maxLength: 128 } },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const { username, password } = req.body
      const attempt = { username: username.slice(0, 64) }

      const lockedMs = throttle.lockedFor(req.ip, username)
      if (lockedMs) {
        await audit(req, { action: 'auth.login', ok: false, actor: attempt, detail: { reason: 'locked' } })
        const min = Math.ceil(lockedMs / 60_000)
        return reply.code(429).send({ error: 'locked', message: `登录失败次数过多，请 ${min} 分钟后再试` })
      }

      const u = await repo.getUserByUsername(username)
      const ok = u ? await verifyPassword(password, u.passwordHash) : (await burnTime(password), false)

      if (!ok || u.disabled) {
        throttle.fail(req.ip, username)
        const reason = !u ? 'unknown_user' : !ok ? 'bad_password' : 'disabled'
        await audit(req, { action: 'auth.login', ok: false, actor: u ? publicUser(u) : attempt, detail: { reason } })
        // 停用账号只在口令正确时才明说，否则统一提示，不泄露账号是否存在
        const message = ok && u.disabled ? '账号已停用，请联系管理员' : '用户名或口令错误'
        return reply.code(401).send({ error: 'bad_credentials', message })
      }

      throttle.reset(req.ip, username)
      const saved = await repo.updateUser(u.id, { lastLoginAt: new Date().toISOString() })
      issueSession(req, reply, saved)
      req.currentUser = publicUser(saved)
      await audit(req, { action: 'auth.login' })
      return { user: publicUser(saved) }
    },
  )

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const u = await loadUser(req)
    reply.clearCookie(COOKIE, { path: '/' })
    if (u) await audit(req, { action: 'auth.logout' })
    return { ok: true }
  })

  app.get('/api/v1/auth/me', { preHandler: requireUser, config: { allowPendingPassword: true } }, async (req) => ({
    user: req.currentUser,
    sessionExpiresAt: new Date(req.sessionExp).toISOString(),
  }))

  app.post(
    '/api/v1/auth/password',
    {
      preHandler: requireUser,
      config: { allowPendingPassword: true },
      schema: {
        body: {
          type: 'object',
          required: ['oldPassword', 'newPassword'],
          properties: { oldPassword: { type: 'string', maxLength: 128 }, newPassword: { type: 'string', maxLength: 128 } },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const { oldPassword, newPassword } = req.body
      const u = await repo.getUser(req.currentUser.id)
      if (!(await verifyPassword(oldPassword, u.passwordHash))) {
        await audit(req, { action: 'auth.password', ok: false, detail: { reason: 'bad_old_password' } })
        return reply.code(400).send({ error: 'bad_old_password', message: '原口令不正确' })
      }
      const bad = checkPolicy(newPassword, u.username) ?? (newPassword === oldPassword ? '新口令不能与原口令相同' : null)
      if (bad) return reply.code(400).send({ error: 'weak_password', message: bad })

      const saved = await repo.updateUser(u.id, {
        passwordHash: await hashPassword(newPassword),
        mustChangePassword: false,
        tokenVersion: u.tokenVersion + 1, // 其他设备上的登录随之失效
      })
      hub.kickUser(u.id)
      issueSession(req, reply, saved)
      await audit(req, { action: 'auth.password' })
      return { user: publicUser(saved) }
    },
  )

  /* ---------------- 用户管理（管理员） ---------------- */

  const admin = requireRole('admin')
  const userBody = {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    role: { enum: ROLE_IDS },
    dept: { type: ['string', 'null'] },
    disabled: { type: 'boolean' },
  }

  function checkDept(role, dept) {
    if (needsDept(role) && !dept) return '处置员必须指定所属部门'
    if (dept && !DEPT_MAP[dept]) return `未知部门：${dept}`
    return null
  }

  /** 改动后系统里是否还剩至少一个可用的管理员 */
  async function keepsAnAdmin(targetId, next) {
    const all = await repo.listUsers()
    return all.some((u) => {
      const v = u.id === targetId ? { ...u, ...next } : u
      return v.role === 'admin' && !v.disabled
    })
  }

  app.get('/api/v1/users', { preHandler: admin }, async () => ({ items: (await repo.listUsers()).map(publicUser) }))

  app.post(
    '/api/v1/users',
    {
      preHandler: admin,
      schema: {
        body: {
          type: 'object',
          required: ['username', 'name', 'role'],
          properties: {
            username: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,32}$' },
            password: { type: 'string', maxLength: 128 },
            ...userBody,
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const { username, name, role, dept = null, password } = req.body
      const bad = checkDept(role, dept) ?? (password ? checkPolicy(password, username) : null)
      if (bad) return reply.code(400).send({ error: 'invalid', message: bad })
      const initial = password || randomPassword()
      try {
        const u = await repo.createUser({
          id: newUserId(),
          username,
          name,
          role,
          dept: dept || null,
          passwordHash: await hashPassword(initial),
          mustChangePassword: true, // 管理员知道初始口令，首次登录必须改
        })
        await audit(req, { action: 'user.create', target: u.id, detail: { username, role, dept } })
        // 只有系统生成的口令才回传一次；管理员自己指定的不再回显
        return { user: publicUser(u), ...(password ? {} : { initialPassword: initial }) }
      } catch (e) {
        if (e.code === 'conflict') return reply.code(409).send({ error: 'conflict', message: '用户名已存在' })
        throw e
      }
    },
  )

  app.patch(
    '/api/v1/users/:id',
    { preHandler: admin, schema: { body: { type: 'object', properties: userBody, additionalProperties: false, minProperties: 1 } } },
    async (req, reply) => {
      const u = await repo.getUser(req.params.id)
      if (!u) return reply.code(404).send({ error: 'not_found', message: '用户不存在' })
      const patch = { ...req.body }
      const next = { ...u, ...patch }
      if (next.role !== 'handler' && patch.dept === undefined && patch.role) patch.dept = null
      const bad = checkDept(next.role, patch.dept === undefined ? next.dept : patch.dept)
      if (bad) return reply.code(400).send({ error: 'invalid', message: bad })
      if (u.id === req.currentUser.id && (patch.disabled || (patch.role && patch.role !== u.role))) {
        return reply.code(409).send({ error: 'self', message: '不能停用自己或修改自己的角色' })
      }
      if (!(await keepsAnAdmin(u.id, patch))) {
        return reply.code(409).send({ error: 'last_admin', message: '系统至少要保留一个可用的管理员' })
      }
      // 权限相关字段变化：旧凭证作废，立即断开该用户的实时连接
      const security = ['role', 'dept', 'disabled'].some((k) => patch[k] !== undefined && patch[k] !== u[k])
      if (security) patch.tokenVersion = u.tokenVersion + 1
      const saved = await repo.updateUser(u.id, patch)
      if (security) hub.kickUser(u.id)
      const changes = Object.fromEntries(Object.keys(req.body).map((k) => [k, { from: u[k] ?? null, to: saved[k] ?? null }]))
      await audit(req, { action: 'user.update', target: u.id, detail: { username: u.username, changes } })
      return { user: publicUser(saved) }
    },
  )

  app.post('/api/v1/users/:id/reset-password', { preHandler: admin }, async (req, reply) => {
    const u = await repo.getUser(req.params.id)
    if (!u) return reply.code(404).send({ error: 'not_found', message: '用户不存在' })
    const password = randomPassword()
    await repo.updateUser(u.id, {
      passwordHash: await hashPassword(password),
      mustChangePassword: true,
      tokenVersion: u.tokenVersion + 1,
    })
    hub.kickUser(u.id)
    await audit(req, { action: 'user.reset_password', target: u.id, detail: { username: u.username } })
    return { password }
  })

  /* ---------------- 审计查询（管理员） ---------------- */

  app.get(
    '/api/v1/audit',
    {
      preHandler: admin,
      schema: {
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
            beforeId: { type: 'integer', minimum: 1 },
            actorId: { type: 'string' },
            action: { type: 'string', maxLength: 64 },
            ok: { type: 'boolean' },
            since: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    async (req) => ({ items: await repo.listAudit(req.query) }),
  )

  // 审计日志按保留期定时清理（每 6 小时一次）
  const purge = async () => {
    const before = new Date(Date.now() - config.auditRetainDays * 86400_000).toISOString()
    const n = await repo.purgeAudit(before).catch((e) => app.log.error(e))
    if (n) app.log.info(`已清理 ${n} 条超过 ${config.auditRetainDays} 天的审计日志`)
  }
  const purgeTimer = setInterval(purge, 6 * 3600_000)
  purgeTimer.unref()
  app.addHook('onReady', purge)
  app.addHook('onClose', async () => clearInterval(purgeTimer))

  await ensureUsers(repo, config, app.log)
}
