#!/usr/bin/env node
/**
 * 城市包生成器：输入行政区 adcode，从高德（可选）和 OpenStreetMap 生成 cities/<id>/。
 *
 *   node scripts/build-city.js --adcode 330106 --id xihu --name 西湖区 --parent 杭州市
 *   node scripts/build-city.js --adcode 371502 --id dongchangfu --out /tmp/x   # 重建已有城市做对比
 *   node scripts/build-city.js --id xihu --offline                            # 只用缓存重建（不联网）
 *
 * 数据源：
 *   设置了 AMAP_WEB_KEY（高德「Web 服务」Key）时，区界、街道、POI 走高德（GCJ-02，名称最准）；
 *   没有时全部走 OSM：按 --name（可加 --parent 消歧）找行政区关系，上级省市名称用 is_in 补全。
 *   水系、路网、用地始终来自 OSM（高德不提供这些几何）。
 *   --source overture：Overpass 不可用时，改从 Overture Maps（AWS S3，OSM 衍生数据）抽取，
 *   需要 python3 + pyarrow + requests，见 scripts/overture-extract.py。
 *
 * 输出：
 *   geometry.json  每次都重新生成（不要手改）
 *   city.json      只在不存在时生成初稿；已存在时写到 .cache/city.draft.json 供对照，不覆盖人工修改
 *                  （--overwrite-city 强制覆盖）
 *   .cache/        原始响应缓存（已 gitignore），--offline 时只读它；也可以 --osm-file 指定手工导出的 Overpass JSON
 *
 * 格式规范见 docs/CITY-PACKAGE.md。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { buildCity } from './city-builder/build.js'
import { toFile } from './city-builder/format.js'
import {
  amapDistrict,
  amapDistrictName,
  amapPois,
  boundaryFromAmap,
  boundaryFromOsm,
  boundaryQuery,
  featuresQuery,
  normalizeOsm,
  overpass,
  parentsFromOsm,
  parentsQuery,
} from './city-builder/sources.js'
import { validateCity, validateGeometry } from '../src/data/cityFormat.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Node 自带的 fetch 默认不走 HTTPS_PROXY；在需要代理的环境里带上 NODE_USE_ENV_PROXY 重启自己
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY && !process.argv.includes('--offline')) {
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } })
  process.exit(r.status ?? 1)
}

const { values: a } = parseArgs({
  options: {
    adcode: { type: 'string' },
    id: { type: 'string' },
    name: { type: 'string' },
    parent: { type: 'string' },
    city: { type: 'string' },
    province: { type: 'string' },
    en: { type: 'string' },
    origin: { type: 'string' },
    out: { type: 'string' },
    'osm-file': { type: 'string' },
    source: { type: 'string', default: 'overpass' },
    offline: { type: 'boolean', default: false },
    refresh: { type: 'boolean', default: false },
    'overwrite-city': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (a.help || (!a.adcode && !a.id)) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*?/, '').replace(/^ \* ?/gm, ''))
  process.exit(a.help ? 0 : 1)
}

const log = (...m) => console.log('·', ...m)
const id = a.id ?? `city-${a.adcode}`
const pkgDir = join(ROOT, 'cities', id)
const outDir = resolve(a.out ?? pkgDir)
const cacheDir = join(pkgDir, '.cache')
mkdirSync(cacheDir, { recursive: true })
mkdirSync(outDir, { recursive: true })

/** 带缓存的取数：有缓存且没 --refresh 就用缓存；--offline 时没缓存直接报错 */
async function cached(name, fetcher) {
  const f = join(cacheDir, name)
  if (existsSync(f) && !a.refresh) return JSON.parse(readFileSync(f, 'utf8'))
  if (a.offline) throw new Error(`离线模式：缓存里没有 ${name}（先联网跑一次，或用 --osm-file）`)
  log(`下载 ${name} …`)
  const t = Date.now()
  const j = await fetcher()
  writeFileSync(f, JSON.stringify(j))
  log(`  完成，${(JSON.stringify(j).length / 1e6).toFixed(1)} MB，${((Date.now() - t) / 1000).toFixed(1)} s`)
  return j
}

const existing = existsSync(join(pkgDir, 'city.json')) ? JSON.parse(readFileSync(join(pkgDir, 'city.json'), 'utf8')) : null
const meta = {
  id,
  adcode: a.adcode ?? existing?.adcode,
  name: a.name ?? existing?.name,
  city: a.city ?? a.parent ?? existing?.city,
  province: a.province ?? existing?.province,
  en: a.en,
}
const AMAP_KEY = process.env.AMAP_WEB_KEY?.trim()

try {
  if (a.source === 'overture' && !a.offline && (a.refresh || !existsSync(join(cacheDir, 'osm-features.json')))) {
    if (!meta.name) throw new Error('--source overture 需要 --name')
    log('从 Overture Maps 抽取（只下载与该区县相交的部分）…')
    const args = [join(ROOT, 'scripts/overture-extract.py'), '--name', meta.name, '--out', cacheDir, ...(a.parent ? ['--parent', a.parent] : [])]
    const r = spawnSync('python3', args, { stdio: 'inherit' })
    if (r.status !== 0) throw new Error('Overture 抽取失败（需要 pip install pyarrow requests）')
  } else if (!['overpass', 'overture'].includes(a.source)) throw new Error(`--source 只能是 overpass 或 overture`)

  /* ---------- 区界 ---------- */
  let boundary
  if (AMAP_KEY && meta.adcode && a.source !== 'overture') {
    log('区界：高德行政区划', meta.adcode)
    boundary = boundaryFromAmap(await cached(`amap-district-${meta.adcode}.json`, () => amapDistrict(meta.adcode, AMAP_KEY)))
    if (!boundary) throw new Error(`高德没有返回 ${meta.adcode} 的边界`)
    meta.name ??= boundary.name
    if (!meta.city) {
      const c = await cached(`amap-name-${meta.adcode.slice(0, 4)}00.json`, () => amapDistrictName(`${meta.adcode.slice(0, 4)}00`, AMAP_KEY))
      meta.city = c.districts?.[0]?.name
    }
    if (!meta.province) {
      const p = await cached(`amap-name-${meta.adcode.slice(0, 2)}0000.json`, () => amapDistrictName(`${meta.adcode.slice(0, 2)}0000`, AMAP_KEY))
      meta.province = p.districts?.[0]?.name
    }
  } else {
    if (!meta.name) throw new Error('没有 AMAP_WEB_KEY 时需要 --name（行政区中文名，如 西湖区），同名时再加 --parent 杭州市')
    log('区界：OpenStreetMap 行政区关系', meta.name, a.parent ? `（${a.parent}）` : '')
    const j = await cached(`osm-boundary.json`, () => overpass(boundaryQuery({ name: meta.name, parent: a.parent }), 'Overpass 区界'))
    boundary = boundaryFromOsm(j, meta.name)
    if (!boundary) throw new Error(`OSM 里没有找到名为「${meta.name}」的行政区边界（试试加 --parent）`)
    if (!meta.city || !meta.province) {
      const at = boundary.center ?? boundary.rings[0][0]
      const par = parentsFromOsm(await cached('osm-parents.json', () => overpass(parentsQuery(at), 'Overpass 上级行政区')))
      meta.city ??= par.city
      meta.province ??= par.province
    }
  }
  meta.city ??= meta.name
  if (!meta.adcode) throw new Error('需要 --adcode（6 位行政区划代码）')

  /* ---------- OSM 要素 ---------- */
  const wgs = boundary.rings.flat()
  // 高德边界是 GCJ-02，查询 OSM 时外扩 0.01°（≈1 km）足以覆盖两套坐标的偏差
  const pad = 0.01
  const box = [
    Math.min(...wgs.map((p) => p[1])) - pad,
    Math.min(...wgs.map((p) => p[0])) - pad,
    Math.max(...wgs.map((p) => p[1])) + pad,
    Math.max(...wgs.map((p) => p[0])) + pad,
  ]
  const osmRaw = a['osm-file']
    ? JSON.parse(readFileSync(resolve(a['osm-file']), 'utf8'))
    : await cached('osm-features.json', () => overpass(featuresQuery(box), 'Overpass 要素'))
  const osm = normalizeOsm(osmRaw)
  log(`OSM：${osm.polygons.length} 个面，${osm.lines.length} 条线，${osm.points.length} 个点`)

  /* ---------- POI ---------- */
  const pois = AMAP_KEY ? await cached(`amap-pois-${meta.adcode}.json`, () => amapPois(meta.adcode, AMAP_KEY)) : null

  /* ---------- 生成 ---------- */
  const origin = a.origin ? (([lng, lat]) => ({ lng, lat }))(a.origin.split(',').map(Number)) : existing?.origin
  const { city, geometry, report } = buildCity({
    boundary,
    osm,
    pois,
    meta,
    options: { origin, metersPerUnit: existing?.metersPerUnit ?? 50, generatedAt: new Date().toISOString().slice(0, 10) },
  })

  // 已有 city.json：geometry 按它的原点生成，并保持它引用的岛屿（如东昌府区的古城岛）存在
  const cityForCheck = existing && !a['overwrite-city'] && outDir === pkgDir ? existing : city
  const errs = [...validateCity(city).map((e) => `city（初稿）：${e}`), ...validateGeometry(geometry, cityForCheck).map((e) => `geometry：${e}`)]

  writeFileSync(join(outDir, 'geometry.json'), toFile(geometry))
  const cityTarget = existing && !a['overwrite-city'] && outDir === pkgDir ? join(cacheDir, 'city.draft.json') : join(outDir, 'city.json')
  writeFileSync(cityTarget, toFile(city))

  log('结果', JSON.stringify(report.counts))
  for (const w of report.warnings) console.log('⚠', w)
  log(`geometry.json → ${join(outDir, 'geometry.json')}`)
  log(`city.json     → ${cityTarget}${cityTarget.includes('.draft') ? '（已有人工维护的 city.json，未覆盖）' : ''}`)
  if (errs.length) {
    console.log('✗ 校验未通过：\n  - ' + errs.join('\n  - '))
    process.exit(2)
  }
  log(`完成。预览：VITE_CITY=${id} npm run dev（后端 CITY=${id}）`)
} catch (e) {
  console.error('✗', e.message)
  process.exit(1)
}
