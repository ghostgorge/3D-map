/**
 * 渲染尺寸守卫 —— 黑闪的根治
 *
 * ── 实测到的故障链 ──────────────────────────────────────────────
 * 1. TresJS 的 useSizes 在 windowSize 模式下用 VueUse 的 useWindowSize()，
 *    它只在 window 的 resize 事件里更新。若页面在"尺寸尚未确定"时完成挂载
 *    （后台标签页打开、窗口最小化后恢复、bfcache 返回、切换虚拟桌面/显示器），
 *    innerWidth 之后会**静默**变成正常值而不派发 resize —— 于是这个值
 *    被永久锁死在 0。
 *
 * 2. TresJS 的 renderer 管理器里这个 watch 是无条件的：
 *
 *        watch([sizes.width, sizes.height, isInitialized], () => {
 *          renderer.setSize(sizes.width.value, sizes.height.value)   // ← 0, 0
 *        })
 *
 *    WebGLRenderer.setSize(0, 0) 会把 canvas 的 backing store 置为 0×0，
 *    画布内容随之作废 —— 黑屏。
 *
 * 3. 之后无论渲染函数怎么兜底，画的都是一张 0×0 的缓冲，救不回来，
 *    直到碰巧有一次 resize 事件把尺寸解锁。
 *
 * 实测佐证：innerWidth=1280 / innerHeight=720，而 canvas.width/height = 0×0；
 * 手动 dispatchEvent(new Event('resize')) 之后立刻恢复成 1280×720。
 *
 * ── 对策 ────────────────────────────────────────────────────────
 * A. 拦截 renderer.setSize，拒绝一切退化尺寸（<1），从源头杜绝 0×0 画布
 * B. 自愈看门狗：用 ResizeObserver + 多种事件 + 低频兜底轮询，
 *    比对"真实 CSS 尺寸"与"当前 backing store"，不一致就自己修回来，
 *    不再等那个可能永远不来的 resize 事件
 */

/**
 * @param {THREE.WebGLRenderer} renderer
 * @param {(w:number,h:number)=>void} [onResize] 尺寸真正变化时的回调（用于同步 EffectComposer）
 * @returns {{ensure:()=>boolean, heal:Function, uninstall:()=>void}} 诊断与控制句柄
 */
export function installRenderGuard(renderer, onResize) {
  const canvas = renderer.domElement
  const nativeSetSize = renderer.setSize.bind(renderer)

  /**
   * 把画布的 CSS 尺寸交还给布局。
   *
   * 守卫装上之前，three 可能已经写过内联的 `width: 1234px`；
   * 那个值一旦和真实视口不符，右侧/左侧就会露出近黑的页面背景 ——
   * 就是「只渲染一条、其余全黑」的画面。
   * 这里把它恢复成 100%，让画布永远严丝合缝地铺满 .scene-layer。
   */
  function restoreCssSizing() {
    if (canvas.style.width !== '100%') canvas.style.width = '100%'
    if (canvas.style.height !== '100%') canvas.style.height = '100%'
  }

  /* ---------- A. 尺寸守卫 ---------- */
  let blockedCount = 0
  let syncCount = 0
  let syncing = false

  renderer.setSize = (w, h, _updateStyle) => {
    if (!(w >= 1) || !(h >= 1)) {
      // 上游（TresJS 的 size watch）又送来了退化尺寸，丢弃它，
      // 保住当前画布 —— 这一步直接消灭了黑屏的成因。
      blockedCount++
      return
    }

    /**
     * 永远传 updateStyle = false。
     *
     * three 的 setSize 默认 updateStyle=true，会写死内联样式：
     *     canvas.style.width  = width + 'px'
     *     canvas.style.height = height + 'px'
     *
     * 而 TresCanvas 是用 Vue 的 style 绑定给画布设 width:100%/height:100% 的。
     * 两者抢同一个属性：Tres 的 size watch 写 px，Vue 每次重渲染又改回 100%。
     * 拖动鼠标时 hover 状态每帧变化 → Vue 不停重渲染 → 画布 CSS 宽度在
     * 「真实视口宽」和「某个过期的 px 值」之间反复翻转，
     * 露出近黑的页面背景 —— 这就是「一拖动就出现黑块」的真正成因。
     *
     * 布局尺寸的唯一真相交给 CSS（100%/100%），
     * 这里只负责改 backing store，绝不碰样式。
     */
    nativeSetSize(w, h, false)

    /**
     * 关键：**同步**通知后期管线一起改尺寸。
     *
     * 画布一旦变大而 EffectComposer 的 render target 还停在旧的小尺寸，
     * 合成结果就只会写进画布的一个子矩形，其余部分是未初始化的黑色 ——
     * 表现为「画面只渲染了一块、其余全黑」的黑块闪现。
     *
     * 这里绝不能依赖 Vue 的 watch：它是异步的（microtask/nextTick），
     * 中间至少会漏出一帧「大画布 + 小缓冲」的错配帧，那一帧就是黑块。
     *
     * composer.setSize() 内部在尺寸不一致时会回调 renderer.setSize()，
     * 所以要用 syncing 挡住重入。
     */
    if (!syncing && onResize) {
      syncing = true
      try {
        onResize(w, h)
        syncCount++
      } finally {
        syncing = false
      }
    }
  }

  /* ---------- B. 自愈看门狗 ---------- */

  /**
   * 画布真正应该有的 CSS 像素尺寸。
   *
   * 必须以**父容器**为准，绝不能读 canvas 自身的 clientWidth ——
   * 画布尺寸正是我们要控制的量，一旦它被写过错误的内联 px，
   * clientWidth 就会回报那个错值，heal() 拿它去比对会认为"一切正常"，
   * 于是错误尺寸被永久锁死（自我强化）。
   * 父容器 .scene-layer 是 position:absolute; inset:0，永远等于真实视口。
   */
  function measure() {
    const parent = canvas.parentElement
    const w = Math.round(parent?.clientWidth ?? 0) || window.innerWidth || 0
    const h = Math.round(parent?.clientHeight ?? 0) || window.innerHeight || 0
    return { w, h }
  }

  let healCount = 0
  function heal(reason) {
    const { w, h } = measure()
    if (w < 1 || h < 1) return // 确实还没有尺寸，等下一次

    const dpr = renderer.getPixelRatio()
    const wantW = Math.floor(w * dpr)
    const wantH = Math.floor(h * dpr)

    if (canvas.width === wantW && canvas.height === wantH) return

    // updateStyle=false：CSS 上画布已经是 100%/100%，
    // 不要让 setSize 写入内联 px 尺寸去和布局打架。
    nativeSetSize(w, h, false)
    restoreCssSizing()
    onResize?.(w, h)
    healCount++
    lastHeal = { reason, w, h, at: Date.now() }
  }

  let lastHeal = null

  /**
   * 每帧调用的快速校验。
   * 正常情况下只读两个属性、不触发布局，开销可以忽略；
   * 只有发现缓冲已经退化时才去量布局并修复 —— 于是黑帧数为 0，
   * 而不用等 500ms 的兜底轮询（实测轮询恢复要 ~55ms，约 3 帧）。
   */
  function ensure() {
    // 快速路径：只读属性，不触发布局
    if (canvas.width >= 1 && canvas.height >= 1) {
      // 顺带守住 CSS 尺寸（字符串比较，同样不触发布局）
      if (canvas.style.width !== '100%' || canvas.style.height !== '100%') {
        restoreCssSizing()
      }
      return true
    }
    heal('per-frame')
    return canvas.width >= 1 && canvas.height >= 1
  }

  const onEvent = (e) => heal(e?.type ?? 'manual')

  const ro =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => heal('resize-observer'))
      : null
  if (ro && canvas.parentElement) ro.observe(canvas.parentElement)

  window.addEventListener('resize', onEvent)
  window.addEventListener('orientationchange', onEvent)
  window.addEventListener('pageshow', onEvent) // bfcache 返回
  window.addEventListener('focus', onEvent)
  document.addEventListener('visibilitychange', onEvent)

  // 兜底轮询：ResizeObserver 和所有事件都不响应的"静默变化"只能靠它兜住。
  // 2Hz 的 clientWidth 读取开销可以忽略，但它是唯一能解开"锁死在 0"的手段。
  const timer = setInterval(() => heal('poll'), 500)

  restoreCssSizing()
  heal('init')

  // 暴露给控制台排查用。
  // 注意：WebGLRenderer 没有 userData 属性（那是 Object3D 才有的），
  // 所以挂到 window 上，不要往 renderer.userData 上写。
  const diag = {
    get blockedDegenerateResizes() {
      return blockedCount
    },
    get composerSyncs() {
      return syncCount
    },
    get heals() {
      return healCount
    },
    get lastHeal() {
      return lastHeal
    },
    measure,
    heal,
    ensure,
  }
  if (typeof window !== 'undefined') window.__renderGuard = diag

  diag.uninstall = () => {
    clearInterval(timer)
    ro?.disconnect()
    window.removeEventListener('resize', onEvent)
    window.removeEventListener('orientationchange', onEvent)
    window.removeEventListener('pageshow', onEvent)
    window.removeEventListener('focus', onEvent)
    document.removeEventListener('visibilitychange', onEvent)
    renderer.setSize = nativeSetSize
    if (typeof window !== 'undefined' && window.__renderGuard === diag) {
      delete window.__renderGuard
    }
  }

  return diag
}
