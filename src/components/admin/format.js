/** 系统管理各页共用的显示格式 */
import { DEPT_MAP } from '@/data/org.js'
import { ROLES } from '@/data/roles.js'

export const fmtTime = (iso) =>
  iso
    ? new Date(iso).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '—'
export const roleLabel = (r) => ROLES[r]?.label ?? (r === 'system' ? '外部系统' : (r ?? '—'))
export const deptName = (d) => (d ? (DEPT_MAP[d]?.name ?? d) : '—')
