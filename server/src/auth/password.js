/**
 * 口令哈希：Node 内置 scrypt，不引入原生依赖（bcrypt 等在信创 / ARM 环境编译常出问题）。
 * 存储格式：scrypt$N$r$p$<salt base64>$<hash base64>，参数随记录保存，以后调参不影响旧口令。
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

// 口令策略前后端共用（登录页改口令时先在前端校验一遍）
export { checkPolicy } from '../../../src/data/roles.js'

const scrypt = promisify(scryptCb)
const N = 16384
const R = 8
const P = 1
const KEYLEN = 32

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P })
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, n, r, p, saltB64, keyB64] = parts
  const expected = Buffer.from(keyB64, 'base64')
  const key = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  })
  return timingSafeEqual(key, expected)
}

/** 用户不存在时也算一次哈希，避免通过响应时间判断用户名是否存在 */
let dummy = null
export async function burnTime(password) {
  dummy ??= await hashPassword('dummy-password-0')
  await verifyPassword(password, dummy)
}

/**
 * 口令策略（参照等保 2.0 三级「身份鉴别」的常见要求）：
 * 至少 8 位、同时包含字母和数字、不能与用户名相同。返回 null 表示通过。
 */
/** 管理员重置时生成的临时口令：12 位，去掉易混字符，满足口令策略 */
export function randomPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ'
  const digits = '23456789'
  const all = letters + digits
  const bytes = randomBytes(12)
  const out = [...bytes].map((b) => all[b % all.length])
  out[0] = letters[bytes[0] % letters.length]
  out[1] = digits[bytes[1] % digits.length]
  return out.join('')
}
