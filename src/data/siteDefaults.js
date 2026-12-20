/**
 * 配置后台的默认值：从 city.js 取出「可配置」的那部分，前后端共用（Node 下可直接 import）。
 *
 * ⚠ 必须在任何代码改动 city.js 里的对象之前加载 —— 前端运行时会把覆盖项、GIS 吸附后的坐标
 *   直接写回 LANDMARKS / DISTRICTS / LAYERS，这里在模块加载时深拷贝一份「出厂值」，
 *   后台的「恢复默认」和合并都以它为准。
 */
import { DISTRICTS, LANDMARKS, LAYERS, LAYER_GROUPS } from './city.js'
import { DEFAULT_CARDS, KINDS } from './siteConfig.js'

/** 默认开启的图层（原来写在 useCityStore 里） */
export const DEFAULT_ON_LAYERS = ['terrain', 'gis', 'roads', 'buildings', 'traffic', 'tourism', 'incidents']

const PRISTINE = structuredClone({
  landmark: LANDMARKS.map(({ id, name, en, layer, district, pos, height, tag, desc, metrics }) => ({
    id, name, en, layer, district, pos, height, tag, desc, metrics,
  })),
  // 片区的范围、颜色、相机位只读展示，不可配置（改了会让建筑重新生成）
  district: DISTRICTS.map(({ id, name, short, intro, area, population, metrics, color, center, bounds }) => ({
    id, name, short, intro, area, population, metrics, color, center, bounds,
  })),
  layer: LAYERS.map(({ id, name, desc, icon, color, group, always }) => ({
    id, name, desc, icon, color, group, always: !!always, defaultOn: DEFAULT_ON_LAYERS.includes(id), hidden: false,
  })),
  card: DEFAULT_CARDS.map((c) => ({ ...c, hidden: false })),
})

/** 某一类的默认值（每次返回新拷贝，可随意修改） */
export function defaultsFor(kind) {
  if (!KINDS.includes(kind)) throw new Error(`未知配置类型：${kind}`)
  return structuredClone(PRISTINE[kind])
}

export const isBuiltin = (kind, id) => PRISTINE[kind]?.some((x) => x.id === id) ?? false

export { LAYER_GROUPS }
