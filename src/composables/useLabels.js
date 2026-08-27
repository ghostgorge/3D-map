import { shallowRef } from 'vue'
import * as THREE from 'three'

/**
 * 场景标签投影
 *
 * 把三维锚点投影到屏幕坐标，再由 HUD 层用普通 DOM 渲染标签。
 * 相比 CSS3D / cientos <Html>，这样：
 *   · 标签始终正对用户，字体清晰不受 WebGL 抗锯齿影响
 *   · 层级、鼠标事件、样式完全由 CSS 控制
 *   · 可统一做背面剔除、距离淡出与数量限流
 */

const anchors = new Map() // id -> { pos: Vector3, data, kind, minDist, maxDist }
export const labels = shallowRef([])

export function registerLabel(id, pos, data, opts = {}) {
  anchors.set(id, {
    pos: new THREE.Vector3(pos[0], pos[1] ?? 0, pos[2]),
    data,
    kind: opts.kind ?? 'poi',
    minDist: opts.minDist ?? 0,
    maxDist: opts.maxDist ?? 420,
  })
  return () => anchors.delete(id)
}

export function clearLabels(prefix) {
  for (const k of [...anchors.keys()]) if (k.startsWith(prefix)) anchors.delete(k)
}

const v = new THREE.Vector3()
let frame = 0

/** 在渲染循环中调用（每 2 帧一次即可，标签移动是平滑的） */
export function updateLabels(camera, width, height, filter) {
  if (!camera || anchors.size === 0) return
  if (++frame % 2) return

  const out = []
  for (const [id, a] of anchors) {
    if (filter && !filter(id, a)) continue

    v.copy(a.pos)
    const dist = v.distanceTo(camera.position)
    if (dist < a.minDist || dist > a.maxDist) continue

    v.project(camera)
    // 在相机背后
    if (v.z > 1) continue
    const x = (v.x * 0.5 + 0.5) * width
    const y = (-v.y * 0.5 + 0.5) * height
    if (x < -160 || x > width + 160 || y < -80 || y > height + 80) continue

    out.push({
      id,
      kind: a.kind,
      data: a.data,
      x: Math.round(x),
      y: Math.round(y),
      dist,
      opacity: dist > a.maxDist * 0.82 ? 1 - (dist - a.maxDist * 0.82) / (a.maxDist * 0.18) : 1,
    })
  }
  // 远的先画，近的压在上面
  out.sort((a, b) => b.dist - a.dist)
  labels.value = out
}
