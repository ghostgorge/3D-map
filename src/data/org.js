/**
 * 组织配置：处置部门、事件来源到部门的默认分派、时限（SLA）
 *
 * ⚠ 这是**项目定制**数据，换一个区县 / 客户就要改这里，状态机（workflow.js）不用动。
 * 阶段 4 的配置后台会把它搬进数据库，届时本文件只作兜底默认值。
 */

/** 处置部门 */
export const DEPARTMENTS = [
  { id: 'traffic-police', name: '交警大队' },
  { id: 'urban-mgmt', name: '城管执法局' },
  { id: 'eco-env', name: '生态环境分局' },
  { id: 'power', name: '供电公司' },
  { id: 'public-security', name: '公安分局' },
  { id: 'culture-tourism', name: '文旅局' },
  { id: 'health', name: '卫健委' },
  { id: 'housing', name: '住建局' },
  { id: 'data-bureau', name: '大数据中心' },
]

export const DEPT_MAP = Object.fromEntries(DEPARTMENTS.map((d) => [d.id, d]))

/** 事件来源的中文名（处置面板、AI 助手共用） */
export const SOURCE_NAMES = {
  traffic: '交通',
  tourism: '文旅',
  security: '安防',
  environment: '环境',
  energy: '能源',
  network: '网络',
  medical: '医疗',
  '12345': '12345 热线',
  patrol: '移动巡查',
  external: '外部系统',
}

/** 事件来源 → 默认派往部门（派单时预选，值班员可改） */
export const DEFAULT_ROUTE = {
  traffic: 'traffic-police',
  tourism: 'culture-tourism',
  security: 'data-bureau', // 监控点位离线属于设备运维
  environment: 'eco-env',
  energy: 'power',
  network: 'data-bureau',
  medical: 'health',
  '12345': 'urban-mgmt',
  patrol: 'urban-mgmt', // 移动端巡查上报（阶段 7）
}

export function defaultDept(source) {
  return DEFAULT_ROUTE[source] ?? 'urban-mgmt'
}

/** 处置时限（毫秒），从上报时刻起算 */
export const SLA_MS = {
  bad: 2 * 3600_000, // 紧急：2 小时
  warn: 24 * 3600_000, // 一般：24 小时
}
