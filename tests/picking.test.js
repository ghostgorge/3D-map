import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { isShown } from '@/composables/usePicking.js'

describe('isShown', () => {
  const build = () => {
    const scene = new THREE.Scene()
    const slot = new THREE.Group() // LayerSlot 外层
    const mesh = new THREE.Mesh()
    scene.add(slot)
    slot.add(mesh)
    return { scene, slot, mesh }
  }

  it('挂在场景上且整条链可见 → true', () => {
    expect(isShown(build().mesh)).toBe(true)
  })

  it('祖先隐藏（图层关闭）→ false', () => {
    const { slot, mesh } = build()
    slot.visible = false
    expect(isShown(mesh)).toBe(false)
  })

  it('自身隐藏 → false', () => {
    const { mesh } = build()
    mesh.visible = false
    expect(isShown(mesh)).toBe(false)
  })

  it('已从场景摘下 → false', () => {
    const { slot, mesh } = build()
    slot.remove(mesh)
    expect(isShown(mesh)).toBe(false)
    const orphan = new THREE.Group()
    orphan.add(new THREE.Mesh())
    expect(isShown(orphan.children[0])).toBe(false)
  })
})
