import { getCurrentInstance, onBeforeUnmount } from 'vue'
import * as THREE from 'three'

/**
 * 场景拾取（射线检测）
 *
 * 为什么自己写而不用 TresJS 内置的 @click：
 * 建筑用 InstancedMesh 渲染，需要拿到 intersection.instanceId 才能定位到具体楼栋，
 * 自建 raycaster 也便于统一节流、区分“拖拽”与“点击”。
 *
 * 组件调用 registerPickable(object3D, resolve) 注册可拾取对象，
 * resolve(intersection) 返回一个 payload（null 表示忽略本次命中）。
 */

const registry = new Map() // object3D -> resolve

export function registerPickable(object, resolve) {
  if (!object) return () => {}
  registry.set(object, resolve)
  const off = () => registry.delete(object)

  // 只有在 setup 上下文里才能注册生命周期钩子。
  // GisLayer 等组件是在 watch 回调（GIS 数据到达后）里注册拾取对象的，
  // 那时已经没有活动组件实例 —— 直接调 onBeforeUnmount 会触发
  // "onBeforeUnmount is called when there is no active component instance" 警告，
  // 而且钩子并不会生效，对象泄漏在注册表里。
  // 这种情况由调用方自己收集返回的 off() 负责清理。
  if (getCurrentInstance()) onBeforeUnmount(off)

  return off
}

/**
 * 对象是否真的显示在场景里：自身与所有祖先都 visible，且挂在场景上。
 * 图层隐藏时改的是 LayerSlot 外层 group 的 visible，
 * 只看对象自己的 visible 会让隐藏图层仍然能被点中。
 */
export function isShown(o) {
  let n = o
  while (n) {
    if (!n.visible) return false
    if (n.isScene) return true
    n = n.parent
  }
  return false // 已从场景摘下
}

export function createPicker({ domElement, getCamera, onHover, onSelect }) {
  const raycaster = new THREE.Raycaster()
  raycaster.params.Points.threshold = 1.2
  const ndc = new THREE.Vector2()
  const screen = { x: 0, y: 0 }

  let dirty = false
  let inside = false
  let downAt = null
  let lastHoverKey = null
  const objects = [] // 复用的候选数组，避免每次射线都分配

  /**
   * 画布矩形缓存。
   *
   * getBoundingClientRect() 会强制同步布局；放在 pointermove 里意味着
   * 高刷新率鼠标每秒能逼出上千次布局计算，拖动时主线程直接被拖垮，
   * 而且这种强制刷新会把本来还没生效的样式变更立刻应用出来 ——
   * 「一拖动就出问题、静止就正常」正是这么来的。
   * 画布是 position:fixed 铺满视口的，矩形只在 resize/滚动时才会变，
   * 缓存起来即可。
   */
  let rect = domElement.getBoundingClientRect()
  const refreshRect = () => {
    rect = domElement.getBoundingClientRect()
  }
  window.addEventListener('resize', refreshRect)
  window.addEventListener('scroll', refreshRect, true)

  const onPointerMove = (e) => {
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
    screen.x = e.clientX
    screen.y = e.clientY
    inside = true
    // 拖拽旋转/平移时不做悬停检测：一次射线要遍历约 1.8 万个建筑实例，
    // 拖动中每帧都打一次纯属浪费，且提示框跟着乱跳。松手后下一次移动再恢复。
    dirty = e.buttons === 0
  }

  /** 清掉悬停（离开画布、开始拖拽时） */
  const clearHover = () => {
    if (lastHoverKey === null) return
    lastHoverKey = null
    domElement.style.cursor = 'default'
    // changed=true：必须让上层回写 hovered=null，否则高亮与提示框会残留
    onHover?.(null, screen, true)
  }

  const onPointerLeave = () => {
    inside = false
    dirty = false
    clearHover()
  }

  const onPointerDown = (e) => {
    downAt = { x: e.clientX, y: e.clientY }
    clearHover()
  }

  const onPointerUp = (e) => {
    if (!downAt) return
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y)
    downAt = null
    if (moved > 5) return // 视为拖拽，不触发选中
    const hit = cast()
    onSelect?.(hit)
  }

  function cast() {
    const camera = getCamera()
    if (!camera || registry.size === 0) return null
    raycaster.setFromCamera(ndc, camera)
    objects.length = 0
    for (const o of registry.keys()) if (isShown(o)) objects.push(o)
    if (!objects.length) return null
    const hits = raycaster.intersectObjects(objects, true)
    for (const hit of hits) {
      // 命中的可能是注册对象的后代，向上找到注册者
      let node = hit.object
      let resolve = registry.get(node)
      while (!resolve && node.parent) {
        node = node.parent
        resolve = registry.get(node)
      }
      if (!resolve) continue
      const payload = resolve(hit)
      if (payload) return payload
    }
    return null
  }

  /**
   * 在渲染循环里调用，节流后的悬停检测。
   *
   * 只在命中目标**真正变化**时才回写响应式状态：
   * 原先每次 pointermove 都写 store，拖动时等于每帧触发一轮 Vue 组件更新，
   * 在 2560 宽的屏幕上整个 HUD 都要重新计算，白白吃掉主线程。
   */
  function update() {
    if (!dirty || !inside) return
    dirty = false

    const hit = cast()
    const key = hit ? `${hit.kind}:${hit.id}` : null
    const changed = key !== lastHoverKey

    if (changed) {
      lastHoverKey = key
      domElement.style.cursor = hit ? 'pointer' : 'default'
    }

    // 目标没变时，只有在提示框可见的情况下才需要更新坐标
    if (changed || hit) onHover?.(hit, screen, changed)
  }

  domElement.addEventListener('pointermove', onPointerMove)
  domElement.addEventListener('pointerleave', onPointerLeave)
  domElement.addEventListener('pointerdown', onPointerDown)
  domElement.addEventListener('pointerup', onPointerUp)

  function dispose() {
    window.removeEventListener('resize', refreshRect)
    window.removeEventListener('scroll', refreshRect, true)
    domElement.removeEventListener('pointermove', onPointerMove)
    domElement.removeEventListener('pointerleave', onPointerLeave)
    domElement.removeEventListener('pointerdown', onPointerDown)
    domElement.removeEventListener('pointerup', onPointerUp)
  }

  return { update, dispose, cast }
}
