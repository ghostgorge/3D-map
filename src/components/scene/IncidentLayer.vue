<script setup>
/**
 * 事件处置图层：未办结告警的三维标记
 *
 *   光柱 + 底部脉冲环 + 悬浮菱形头，颜色按处置状态（见 workflow.js 的 STATUS_META）
 *   紧急（bad）略大；超时的额外套一圈快速红色脉冲；当前选中的放大
 *
 * 用固定大小的对象池（POOL 个标记）：事件流转、新增、办结时只改位置、材质和显隐，
 * 不创建也不销毁网格 —— 告警数据变化频繁，这样不会在渲染循环里制造垃圾和卡顿。
 */
import { onBeforeUnmount, watch } from 'vue'
import { useLoop } from '@tresjs/core'
import * as THREE from 'three'

import { useIncidents } from '@/composables/useIncidents.js'
import { STATUS_META, isOverdue } from '@/data/workflow.js'
import { DEPT_MAP } from '@/data/org.js'
import { createBeamMaterial, createPulseRingMaterial, ClockBus } from '@/three/shaders.js'
import { registerPickable } from '@/composables/usePicking.js'

const POOL = 48
const BEAM_H = 7

const { ui, markers, now } = useIncidents()
const bus = new ClockBus()
const root = new THREE.Group()

/* ---------- 按状态共享的材质 ---------- */
const mats = {}
for (const [status, meta] of Object.entries(STATUS_META)) {
  mats[status] = {
    beam: bus.add(createBeamMaterial(meta.color, { opacity: 0.7, speed: 1.1 })),
    ring: bus.add(createPulseRingMaterial(meta.color, { speed: 0.55, count: 2, opacity: 0.85 })),
    head: new THREE.MeshBasicMaterial({ color: meta.color, transparent: true, opacity: 0.95 }),
  }
}
const overdueMat = bus.add(createPulseRingMaterial('#ff3355', { speed: 1.6, count: 3, opacity: 1 }))

const beamGeo = new THREE.CylinderGeometry(0.28, 0.5, BEAM_H, 10, 1, true)
const ringGeo = new THREE.PlaneGeometry(9, 9)
const alertGeo = new THREE.PlaneGeometry(15, 15)
const headGeo = new THREE.OctahedronGeometry(0.75, 0)
const hitGeo = new THREE.BoxGeometry(2.6, BEAM_H + 2, 2.6)
const hitMat = new THREE.MeshBasicMaterial({ visible: false })

/* ---------- 对象池 ---------- */
const slots = Array.from({ length: POOL }, () => {
  const g = new THREE.Group()
  g.visible = false

  const beam = new THREE.Mesh(beamGeo, mats.reported.beam)
  beam.position.y = BEAM_H / 2 + 0.2
  beam.renderOrder = 16

  const ring = new THREE.Mesh(ringGeo, mats.reported.ring)
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.26
  ring.renderOrder = 17

  const alert = new THREE.Mesh(alertGeo, overdueMat)
  alert.rotation.x = -Math.PI / 2
  alert.position.y = 0.28
  alert.renderOrder = 18
  alert.visible = false

  const head = new THREE.Mesh(headGeo, mats.reported.head)
  head.position.y = BEAM_H + 1.1

  const hit = new THREE.Mesh(hitGeo, hitMat)
  hit.position.y = BEAM_H / 2

  g.add(beam, ring, alert, head, hit)
  root.add(g)

  const slot = { g, beam, ring, alert, head, event: null, phase: Math.random() * Math.PI * 2 }
  registerPickable(g, () => {
    const e = slot.event
    if (!e) return null
    const dept = DEPT_MAP[e.dept]?.name
    return {
      kind: 'incident',
      id: e.id,
      name: e.text,
      sub: [STATUS_META[e.status]?.label, dept, isOverdue(e, now.value) ? '已超时' : null].filter(Boolean).join(' · '),
    }
  })
  return slot
})

function sync() {
  const list = markers.value
  if (list.length > POOL) console.warn(`[incidents] 未办结告警 ${list.length} 条，超出标记上限 ${POOL}，只显示前 ${POOL} 条`)
  slots.forEach((s, i) => {
    const e = list[i]
    s.event = e ?? null
    s.g.visible = !!e
    if (!e) return
    const m = mats[e.status] ?? mats.reported
    s.beam.material = m.beam
    s.ring.material = m.ring
    s.head.material = m.head
    s.alert.visible = isOverdue(e, now.value)
    s.g.position.set(e.pos[0], 0, e.pos[1])
    const scale = (e.level === 'bad' ? 1.25 : 1) * (e.id === ui.selectedId ? 1.35 : 1)
    s.g.scale.setScalar(scale)
  })
}
sync()
watch([markers, () => ui.selectedId, now], sync)

const { onBeforeRender } = useLoop()
onBeforeRender(({ elapsed }) => {
  bus.tick(elapsed)
  for (const s of slots) {
    if (!s.g.visible) continue
    s.head.rotation.y = elapsed * 1.4 + s.phase
    s.head.position.y = BEAM_H + 1.1 + Math.sin(elapsed * 2 + s.phase) * 0.35
  }
})

onBeforeUnmount(() => {
  bus.dispose()
  for (const m of Object.values(mats)) m.head.dispose()
  for (const g of [beamGeo, ringGeo, alertGeo, headGeo, hitGeo]) g.dispose()
  hitMat.dispose()
})

</script>

<template>
  <primitive :object="root" />
</template>
