<script setup>
/**
 * 地标图层（层级 3 的核心入口）
 * 城市包里带 model 字段的地标用专门的程序化模型（东昌府区：光岳楼 / 铁塔 / 山陕会馆 / 水城明珠），
 * 其余地标用带发光冠的塔楼体块。hero 地标是场景锚点：始终显示、远距离可见、宝顶缓慢自转。每个地标下方带扩散光环与光柱。
 *
 * 注：为在 10km 尺度下保持可读性，地标体量做了约 4~6 倍夸张。
 *
 * 地标清单来自配置后台（阶段 4）：useSiteConfig 把配置写回 LANDMARKS，
 * 有增删改时 CityScene 以 rev.landmark 为 key 整层重建本组件。
 */
import { onBeforeUnmount, watch, watchEffect } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { LANDMARKS, islandAt } from '@/data/city.js'
import { createBeamMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import {
  buildGuangyueTower,
  buildGuildHall,
  buildIronPagoda,
  buildPearlTheatre,
  buildTowerLandmark,
} from '@/three/geo.js'
import { useCityStore } from '@/composables/useCityStore.js'
import { registerPickable } from '@/composables/usePicking.js'
import { clearLabels, registerLabel } from '@/composables/useLabels.js'
import { useGisCity } from '@/gis/useGisCity.js'

const { state } = useCityStore()
const { gis } = useGisCity()
const bus = new ClockBus()
const root = new THREE.Group()

const LAYER_COLOR = {
  tourism: '#ff8a4c',
  buildings: '#4ea8ff',
  traffic: '#ffd35c',
  network: '#00e5ff',
}

const entries = []

for (const lm of LANDMARKS) {
  const [x, z] = lm.pos
  const color = LAYER_COLOR[lm.layer] ?? '#00e5ff'
  const g = new THREE.Group()
  g.position.set(x, 0, z)

  let model
  switch (lm.model) {
    case 'guangyue-tower':
      model = buildGuangyueTower(1.15)
      break
    case 'iron-pagoda':
      model = buildIronPagoda(1.0)
      break
    case 'guild-hall':
      model = buildGuildHall(0.9)
      break
    case 'pearl-theatre':
      model = buildPearlTheatre(1.0)
      break
    default:
      model = buildTowerLandmark(lm.height * 3.4, color, 1.0)
  }
  // 落在抬高的岛屿台地上（如古城岛）的地标跟着抬高，其余贴地
  g.position.y = islandAt(x, z)?.raise ?? 0
  g.add(model)

  const modelH = model.userData.height ?? lm.height * 4

  // 底部扩散光环
  const ringMat = bus.add(createPulseRingMaterial(color, { speed: 0.42, count: 3, opacity: 0.75 }))
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), ringMat)
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.12
  ring.renderOrder = 14
  g.add(ring)

  // 竖直光柱
  const beamMat = bus.add(createBeamMaterial(color, { opacity: 0.42, speed: 0.7 }))
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.9, 14, 12, 1, true), beamMat)
  beam.position.y = 7
  beam.renderOrder = 15
  g.add(beam)

  // 拾取用的不可见包围盒（比模型本身更好点）
  const hitBox = new THREE.Mesh(
    new THREE.BoxGeometry(4.2, Math.max(modelH, 2.5), 4.2),
    new THREE.MeshBasicMaterial({ visible: false }),
  )
  hitBox.position.y = Math.max(modelH, 2.5) / 2
  g.add(hitBox)

  root.add(g)
  entries.push({ lm, group: g, ringMat, beamMat, beam, ring, modelH, color })

  registerPickable(g, () => ({
    kind: 'landmark',
    id: lm.id,
    name: lm.name,
    sub: lm.tag,
    district: lm.district,
    pos: lm.pos,
    height: modelH / 3.4,
    en: lm.en,
    tag: lm.tag,
    desc: lm.desc,
    metrics: lm.metrics,
    layer: lm.layer,
  }))

  // 标签按距离渐次出现：全域俯瞰时只留最重要的几处，推近后其余陆续浮现
  registerLabel(
    `lm:${lm.id}`,
    [x, modelH + 1.6, z],
    { ...lm, modelH },
    { kind: 'landmark', maxDist: lm.hero ? 400 : 165 },
  )
}

/**
 * GIS 就绪后，把地标挪到高德返回的真实经纬度上。
 * 只在偏移合理（<15 单位 = 750m）时才吸附 —— 检索结果偶尔会命中同名的
 * 分店或周边设施，位置离谱时保留手工标定的坐标更稳妥。
 */
watch(
  () => gis.status,
  (s) => {
    if (s !== 'ready') return
    for (const e of entries) {
      // 后台手工指定过坐标的地标以配置为准，不吸附
      if (e.lm.manualPos) continue
      const real = gis.places[e.lm.id]
      if (!real?.scene) continue
      const [rx, rz] = real.scene
      const drift = Math.hypot(rx - e.lm.pos[0], rz - e.lm.pos[1])
      if (drift > 15) {
        e.snapped = 'skipped'
        continue
      }
      e.group.position.x = rx
      e.group.position.z = rz
      e.lm.pos = [rx, rz]
      e.snapped = 'gis'
      // 标签锚点跟着走
      registerLabel(
        `lm:${e.lm.id}`,
        [rx, e.modelH + 1.6, rz],
        { ...e.lm, modelH: e.modelH, gis: true },
        { kind: 'landmark', maxDist: e.lm.hero ? 400 : 165 },
      )
    }
  },
  { immediate: true },
)

/* 图层开关：地标按其所属功能模块显隐（hero 地标始终保留，它是场景锚点） */
watchEffect(() => {
  for (const e of entries) {
    e.group.visible = !!e.lm.hero || state.layers[e.lm.layer] !== false
  }
})

/* 选中态：光环/光柱增强 */
watchEffect(() => {
  const sel = state.selected
  for (const e of entries) {
    const on = sel?.kind === 'landmark' && sel.id === e.lm.id
    e.ringMat.uniforms.uOpacity.value = on ? 1.4 : 0.75
    e.beamMat.uniforms.uOpacity.value = on ? 0.95 : 0.42
    e.beam.scale.setScalar(on ? 1.25 : 1)
  }
})

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => {
  bus.tick(elapsed)
  // hero 地标（东昌府区为光岳楼）缓慢摆动，作为场景的“心跳”
  const gy = entries.find((e) => e.lm.hero)
  if (gy) gy.group.rotation.y = Math.sin(elapsed * 0.08) * 0.06
})

onBeforeUnmount(() => {
  // 重建时旧标签要清掉，否则被删除的地标还会留着标签
  clearLabels('lm:')
  bus.dispose()
  root.traverse((o) => {
    o.geometry?.dispose?.()
    if (o.material && !bus.mats.has(o.material)) o.material.dispose?.()
  })
})
</script>

<template>
  <primitive :object="root" />
</template>
