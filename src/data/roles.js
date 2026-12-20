/**
 * 角色与权限（前端、后端共用）
 *
 *   leader   领导       只看不动：大屏、事件、时间线都能看，不能操作工单
 *   operator 值班员     指挥中心：派单、无效结案、核查通过、驳回重办
 *   handler  处置员     属于某个部门：只能签收、退回、提交「派给本部门」的工单
 *   admin    管理员     用户管理、审计日志，以及全部工单操作（兜底处理）
 *
 * 服务端是唯一的裁决方，前端只用这些函数决定显示哪些按钮。
 * 本文件不依赖浏览器或 Vue。
 */

export const ROLES = {
  leader: { label: '领导', desc: '只读：查看大屏、事件与处置进度' },
  operator: { label: '值班员', desc: '派单、无效结案、核查通过、驳回重办' },
  handler: { label: '处置员', desc: '签收、退回、提交本部门的工单' },
  admin: { label: '管理员', desc: '用户管理、审计日志、全部工单操作' },
}

export const ROLE_IDS = Object.keys(ROLES)

/**
 * 演示账号。后端 DEMO_USERS=1 时自动创建（口令见 docs/API.md）；
 * 纯前端 mock 模式下登录页直接列出它们供点选。管理员账号 admin 另行创建，不在此列。
 */
export const DEMO_ACCOUNTS = [
  { username: 'leader', name: '张局长', role: 'leader' },
  { username: 'operator', name: '李值班', role: 'operator' },
  { username: 'handler', name: '王警官', role: 'handler', dept: 'traffic-police' },
  { username: 'handler2', name: '赵队员', role: 'handler', dept: 'urban-mgmt' },
]

/** 各角色可执行的工单动作（见 workflow.js 的 ACTIONS） */
export const ROLE_ACTIONS = {
  leader: [],
  operator: ['dispatch', 'dismiss', 'approve', 'reject'],
  handler: ['accept', 'return', 'submit'],
  admin: ['dispatch', 'dismiss', 'accept', 'return', 'submit', 'approve', 'reject'],
}

/**
 * 能否在移动端「巡查上报」新事件（阶段 7）。领导只读，不上报。
 * 上报后进入「待派单」，由值班员派单，和其他来源的告警走同一套流程。
 */
export const REPORT_ROLES = ['operator', 'handler', 'admin']
export const canReport = (user) => !!user && REPORT_ROLES.includes(user.role)

/** 处置员必须归属部门；其他角色的 dept 可空 */
export const needsDept = (role) => role === 'handler'

/**
 * 判断用户能否对某条事件执行某个动作。
 * 返回 null 表示可以，否则返回可直接展示的原因。
 * 只判断「权限」，状态是否允许由 workflow.applyAction 判断。
 */
export function denyReason(user, event, action) {
  if (!user) return '请先登录'
  if (!ROLE_ACTIONS[user.role]?.includes(action)) return `「${ROLES[user.role]?.label ?? user.role}」无权执行此操作`
  if (user.role === 'handler' && event.dept !== user.dept) return '该工单未派给你所在的部门'
  return null
}

export const canAct = (user, event, action) => denyReason(user, event, action) === null

export const isAdmin = (user) => user?.role === 'admin'

/**
 * 口令策略：至少 8 位，同时包含字母和数字，不能与用户名相同。
 * 返回 null 表示通过，否则返回原因。服务端在改口令、建用户时用同一个函数校验。
 */
export function checkPolicy(password, username = '') {
  if (typeof password !== 'string' || password.length < 8) return '口令至少 8 位'
  if (password.length > 128) return '口令不能超过 128 位'
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return '口令必须同时包含字母和数字'
  if (username && password.toLowerCase() === username.toLowerCase()) return '口令不能与用户名相同'
  return null
}
